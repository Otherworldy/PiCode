import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  acquireDesktopOutLock,
  assertDesktopOutNotLocked,
  DESKTOP_OUT_LOCK_PID_ENV,
} from "./desktop-out-lock.mjs";

async function createLockFixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "picode-desktop-out-lock-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return join(dir, "desktop-out.lock");
}

test("acquire and release desktop out lock cleanly", async (t) => {
  const lockPath = await createLockFixture(t);
  const lock = acquireDesktopOutLock({
    mode: "dev:desktop",
    lockPath,
    pid: 11111,
    isProcessAlive: () => true,
  });

  assert.equal(existsSync(lockPath), true);
  const raw = JSON.parse(await readFile(lockPath, "utf8"));
  assert.equal(raw.pid, 11111);
  assert.equal(raw.mode, "dev:desktop");
  assert.equal(typeof raw.token, "string");

  lock.release();
  assert.equal(existsSync(lockPath), false);
  // 重复 release 必须幂等。
  lock.release();
});

test("rejects concurrent lock acquisition when holder pid is alive", async (t) => {
  const lockPath = await createLockFixture(t);
  const lock = acquireDesktopOutLock({
    mode: "dev:desktop",
    lockPath,
    pid: 22222,
    isProcessAlive: (pid) => pid === 22222,
  });

  assert.throws(
    () =>
      acquireDesktopOutLock({
        mode: "bundle:desktop",
        lockPath,
        pid: 33333,
        isProcessAlive: (pid) => pid === 22222,
      }),
    /无法启动 bundle:desktop.*dev:desktop \(pid=22222/,
  );

  lock.release();
});

test("reclaims stale lock left by an exited process or corrupted file", async (t) => {
  const lockPath = await createLockFixture(t);

  await writeFile(
    lockPath,
    JSON.stringify({ pid: 99999, mode: "dev:desktop", startedAt: "2026-01-01T00:00:00.000Z" }),
    "utf8",
  );

  const lock = acquireDesktopOutLock({
    mode: "bundle:desktop",
    lockPath,
    pid: 44444,
    isProcessAlive: (pid) => pid === 44444,
  });
  assert.equal(lock.record.pid, 44444);
  lock.release();

  await writeFile(lockPath, "{broken-json", "utf8");
  const lockAfterCorrupt = acquireDesktopOutLock({
    mode: "bundle:desktop",
    lockPath,
    pid: 55555,
    isProcessAlive: () => true,
  });
  assert.equal(lockAfterCorrupt.record.pid, 55555);
  lockAfterCorrupt.release();
});

test("assertDesktopOutNotLocked allows child process via env pid and rejects external process", async (t) => {
  const lockPath = await createLockFixture(t);
  const lock = acquireDesktopOutLock({
    mode: "bundle:desktop",
    lockPath,
    pid: 66666,
    isProcessAlive: (pid) => pid === 66666,
  });

  // 持有父进程传递的锁 PID 时放行。
  assert.doesNotThrow(() =>
    assertDesktopOutNotLocked({
      mode: "desktop production build",
      lockPath,
      pid: 77777,
      env: { [DESKTOP_OUT_LOCK_PID_ENV]: "66666" },
      isProcessAlive: (pid) => pid === 66666,
    }),
  );

  // 未携带匹配锁 PID 的并发进程（如另一个终端的 --skip-build 或 build）直接拒绝。
  assert.throws(
    () =>
      assertDesktopOutNotLocked({
        mode: "bundle:desktop (--skip-build)",
        lockPath,
        pid: 88888,
        env: {},
        isProcessAlive: (pid) => pid === 66666,
      }),
    /无法启动 bundle:desktop \(--skip-build\).*bundle:desktop \(pid=66666/,
  );

  lock.release();
});

test("release does not remove a lock owned by a newer holder", async (t) => {
  const lockPath = await createLockFixture(t);
  const first = acquireDesktopOutLock({
    mode: "dev:desktop",
    lockPath,
    pid: 10001,
    isProcessAlive: (pid) => pid === 10001,
  });

  // 模拟进程 10001 挂掉后被进程 10002 接管锁文件。
  const second = acquireDesktopOutLock({
    mode: "bundle:desktop",
    lockPath,
    pid: 10002,
    isProcessAlive: (pid) => pid === 10002,
  });

  first.release();
  assert.equal(existsSync(lockPath), true);
  const current = JSON.parse(await readFile(lockPath, "utf8"));
  assert.equal(current.pid, 10002);

  second.release();
  assert.equal(existsSync(lockPath), false);
});
