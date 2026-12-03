import { randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, resolve } from "node:path";
import process from "node:process";

export const DESKTOP_OUT_LOCK_PID_ENV = "PICODE_DESKTOP_OUT_LOCK_PID";

const DEFAULT_MAX_RETRIES = 4;

export function resolveDesktopOutLockPath(
  workspaceRoot = resolve(import.meta.dirname, "../../.."),
) {
  // 锁文件放在仓库已有忽略目录 .zcode-runtime 下，避免放到 packages/desktop/out 内被 pre-dev/clean 误删，
  // 也不会在 git status 中产生未跟踪噪音。
  return resolve(workspaceRoot, ".zcode-runtime", "desktop-out.lock");
}

export function defaultIsProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }

  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

function readLockRecord(lockPath) {
  try {
    const raw = readFileSync(lockPath, "utf8");
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") {
      return null;
    }
    if (!Number.isInteger(parsed.pid) || parsed.pid <= 0 || typeof parsed.mode !== "string") {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function formatConflictMessage({ requesterMode, holder, lockPath }) {
  return [
    `无法启动 ${requesterMode}：packages/desktop/out 正被 ${holder.mode} (pid=${holder.pid}, startedAt=${holder.startedAt ?? "unknown"}) 占用。`,
    "dev:desktop（tsup --watch）与 bundle:desktop/build 共享 packages/desktop/out 目录，并发写入会导致 app.asar 文件偏移错位并产出无法启动的安装包。",
    `请先停止冲突进程后重试（如确认进程已退出，可检查锁文件 ${lockPath}）。`,
  ].join("\n");
}

function tryRemoveStaleLock(lockPath) {
  try {
    rmSync(lockPath, { force: true });
  } catch {
    // 并发清理时忽略已删除错误，由下一轮重试或检查决定最终结果。
  }
}

export function assertDesktopOutNotLocked({
  mode,
  lockPath = resolveDesktopOutLockPath(),
  env = process.env,
  pid = process.pid,
  isProcessAlive = defaultIsProcessAlive,
}) {
  if (!existsSync(lockPath)) {
    return;
  }

  const holder = readLockRecord(lockPath);
  if (!holder || !isProcessAlive(holder.pid)) {
    tryRemoveStaleLock(lockPath);
    return;
  }

  const allowedOwnerPidRaw = env?.[DESKTOP_OUT_LOCK_PID_ENV];
  const allowedOwnerPid = allowedOwnerPidRaw
    ? Number.parseInt(String(allowedOwnerPidRaw), 10)
    : NaN;
  if (holder.pid === pid || (Number.isInteger(allowedOwnerPid) && holder.pid === allowedOwnerPid)) {
    return;
  }

  throw new Error(formatConflictMessage({ requesterMode: mode, holder, lockPath }));
}

export function acquireDesktopOutLock({
  mode,
  lockPath = resolveDesktopOutLockPath(),
  pid = process.pid,
  isProcessAlive = defaultIsProcessAlive,
  maxRetries = DEFAULT_MAX_RETRIES,
}) {
  mkdirSync(dirname(lockPath), { recursive: true });

  const record = {
    pid,
    mode,
    startedAt: new Date().toISOString(),
    token: randomUUID(),
  };

  let acquired = false;
  for (let attempt = 0; attempt < maxRetries; attempt += 1) {
    try {
      const fd = openSync(lockPath, "wx");
      try {
        writeFileSync(fd, `${JSON.stringify(record, null, 2)}\n`, "utf8");
      } finally {
        closeSync(fd);
      }
      acquired = true;
      break;
    } catch (error) {
      if (error?.code !== "EEXIST") {
        throw error;
      }

      const holder = readLockRecord(lockPath);
      if (!holder || !isProcessAlive(holder.pid)) {
        // 上一次进程崩溃或被强杀留下的过期锁，自动回收后重试原子创建。
        tryRemoveStaleLock(lockPath);
        continue;
      }

      if (holder.pid === pid) {
        // 同一进程重复获取时覆盖刷新记录。
        writeFileSync(lockPath, `${JSON.stringify(record, null, 2)}\n`, "utf8");
        acquired = true;
        break;
      }

      throw new Error(formatConflictMessage({ requesterMode: mode, holder, lockPath }));
    }
  }

  if (!acquired) {
    throw new Error(
      `无法获取 packages/desktop/out 构建锁（重试 ${maxRetries} 次仍发生竞争）：${lockPath}`,
    );
  }

  let released = false;
  const release = () => {
    if (released) {
      return;
    }
    released = true;
    const current = readLockRecord(lockPath);
    if (current && current.pid === record.pid && current.token === record.token) {
      tryRemoveStaleLock(lockPath);
    }
  };

  return {
    lockPath,
    record,
    release,
  };
}
