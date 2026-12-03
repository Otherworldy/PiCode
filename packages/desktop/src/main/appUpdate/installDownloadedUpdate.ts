import { chmod, copyFile, rename, unlink } from "node:fs/promises";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import type { AppUpdateInstallKind } from "@picode/shared";

interface InstallCommand {
  unref(): void;
}

/** 安装器接管后应用必须退出；先让界面上的等待态留够可读时间。 */
const INSTALL_NOTICE_DWELL_MS = 2500;

export async function installDownloadedUpdate(options: {
  filePath: string;
  platform: string;
  appImagePath?: string;
  fallbackAppImagePath?: string;
  /** 静默安装期间独立于安装目录的进度小窗；拉起失败不影响安装。 */
  splash?: () => Promise<void>;
  sleepImpl?: (ms: number) => Promise<void>;
  spawnImpl?: (
    command: string,
    args: string[],
    spawnOptions: { detached: true; stdio: "ignore" },
  ) => InstallCommand;
  copyFileImpl?: (source: string, target: string) => Promise<void>;
  chmodImpl?: (path: string, mode: number) => Promise<void>;
  quit: () => void;
}): Promise<AppUpdateInstallKind> {
  const spawnImpl = options.spawnImpl ?? spawn;
  const launch = (command: string, args: string[]) => {
    const child = spawnImpl(command, args, { detached: true, stdio: "ignore" });
    child.unref();
  };

  if (options.platform === "darwin") {
    launch("open", [options.filePath]);
    return "opened-installer";
  }

  if (options.platform === "linux") {
    const chmodFile = options.chmodImpl ?? chmod;
    const copy = options.copyFileImpl ?? copyFile;
    const runningPath = options.appImagePath ? resolve(options.appImagePath) : undefined;
    const fallbackPath = options.fallbackAppImagePath;
    const runningFromCache =
      runningPath && dirname(runningPath) === dirname(resolve(options.filePath));
    if (
      fallbackPath &&
      (!runningPath || runningFromCache || runningPath === resolve(fallbackPath))
    ) {
      // 启动文件不得与缓存共用同一个路径，否则下一次更新会覆盖已下载资产。
      const target = fallbackPath;
      const staging = `${target}.${randomUUID()}.part`;
      try {
        await copy(options.filePath, staging);
        await chmodFile(staging, 0o755);
        await rename(staging, target);
      } catch (error) {
        await unlink(staging).catch(() => undefined);
        throw error;
      }
      launch(target, []);
      if (options.appImagePath) {
        options.quit();
        return "relaunch";
      }
      return "opened-installer";
    }
    if (options.appImagePath) {
      await copy(options.filePath, options.appImagePath);
      await chmodFile(options.appImagePath, 0o755);
      launch(options.appImagePath, []);
      options.quit();
      return "relaunch";
    }
    await chmodFile(options.filePath, 0o755);
    launch(options.filePath, []);
    return "opened-installer";
  }

  // 安装器一旦接管，窗口马上就会消失：先停留，让用户读到「会关闭、约多久、会自动重开」。
  await (options.sleepImpl ?? sleep)(INSTALL_NOTICE_DWELL_MS);
  try {
    await options.splash?.();
  } catch {
    // 小窗只是提示层，拉起失败（例如策略禁用 PowerShell）不能阻断安装。
  }
  // assisted NSIS 只有同时静默且 --force-run 才会跳过向导，并在结束后重新打开应用。
  launch(options.filePath, ["/S", "--updated", "--force-run"]);
  options.quit();
  return "quit-for-installer";
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
