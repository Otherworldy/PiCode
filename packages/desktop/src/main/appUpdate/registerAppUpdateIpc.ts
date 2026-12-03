import { basename, join } from "node:path";
import { app, BrowserWindow, ipcMain } from "electron";
import { PlatformChannels, ZCODE_VERSION, type AppUpdateSnapshot } from "@picode/shared";
import { readBuildMetadata } from "../about.js";
import { createAppUpdateController } from "./appUpdateController.js";
import { startAppUpdateScheduler } from "./appUpdateScheduler.js";
import { installDownloadedUpdate } from "./installDownloadedUpdate.js";
import { showInstallSplash } from "./installSplash.js";
import { readWorkspacePackageVersion, resolveDesktopProductVersion } from "./productVersion.js";
import { createUpdateFetch, type UpdateNetworkSettings } from "./proxyFetch.js";

export interface AppUpdateIpcHandle {
  syncPreferences: (patch: {
    autoCheckAppUpdates?: boolean;
    includePrereleaseUpdates?: boolean;
  }) => void;
}

export function registerAppUpdateIpc(options: {
  logger: { info: (...args: unknown[]) => void; warn: (...args: unknown[]) => void };
  quit: () => void;
  /** 应用内设置的界面语言：小窗文案跟它走，不用系统语言，否则会出现界面中文/小窗英文。 */
  getLocale?: () => string;
  readNetworkSettings?: () => Promise<UpdateNetworkSettings>;
  readUpdatePreferences?: () => Promise<{
    autoCheckAppUpdates: boolean;
    includePrereleaseUpdates: boolean;
  }>;
}): AppUpdateIpcHandle {
  let stopScheduler: (() => void) | null = null;
  let explicitAutoCheckOverride: boolean | null = null;

  const readUpdatePreferences = async () => {
    try {
      const prefs = await options.readUpdatePreferences?.();
      return {
        autoCheckAppUpdates: explicitAutoCheckOverride ?? prefs?.autoCheckAppUpdates ?? true,
        includePrereleaseUpdates: prefs?.includePrereleaseUpdates ?? false,
      };
    } catch {
      return {
        autoCheckAppUpdates: explicitAutoCheckOverride ?? true,
        includePrereleaseUpdates: false,
      };
    }
  };
  const fetchImpl: typeof fetch = async (input, init) => {
    const settings = (await options.readNetworkSettings?.()) ?? {};
    return createUpdateFetch(settings)(input, init);
  };
  const cacheDir = join(app.getPath("userData"), "app-update");
  const appImagePath = process.platform === "linux" ? process.env.APPIMAGE : undefined;
  const controller = createAppUpdateController({
    fetchImpl,
    readUpdatePreferences,
    currentVersion: resolveDesktopProductVersion({
      packageVersion: app.isPackaged ? undefined : readWorkspacePackageVersion(import.meta.dirname),
      metadataVersion: readBuildMetadata()?.appVersion,
      injectedVersion: ZCODE_VERSION,
      electronAppVersion: app.getVersion(),
      electronRuntimeVersion: process.versions.electron,
    }),
    runtime: { platform: process.platform, arch: process.arch },
    isPackaged: app.isPackaged,
    cacheDir,
    ...(appImagePath ? { runningAppImagePath: appImagePath } : {}),
    broadcast: (snapshot) => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) {
          window.webContents.send(PlatformChannels.AppUpdateStateChanged, snapshot);
        }
      }
    },
    installImpl: (filePath) =>
      installDownloadedUpdate({
        filePath,
        platform: process.platform,
        ...(appImagePath ? { appImagePath } : {}),
        ...(process.platform === "linux"
          ? { fallbackAppImagePath: join(app.getPath("userData"), "PiCode.AppImage") }
          : {}),
        // 静默安装没有界面，应用又要退出才能替换文件：退出前拉起独立小窗顶住这段空白期。
        splash: async () => {
          const latestVersion = controller.snapshot().latestVersion;
          const scriptPath = join(app.getPath("temp"), "PiCode-update-splash.ps1");
          try {
            await showInstallSplash({
              scriptPath,
              appProcessName: basename(process.execPath, ".exe"),
              appIconPath: process.execPath,
              ...(latestVersion ? { latestVersion } : {}),
              locale: options.getLocale?.() ?? app.getLocale(),
            });
            options.logger.info("[app-update] splash launched", { scriptPath });
          } catch (error) {
            // 小窗失败会退化成只剩退出前遮罩，没有日志就完全无法排障。
            options.logger.warn("[app-update] splash failed", { scriptPath, error });
            throw error;
          }
        },
        quit: options.quit,
      }),
  });

  const logResult = (action: string, snapshot: AppUpdateSnapshot) => {
    if (snapshot.phase === "error") {
      options.logger.warn("[app-update] failed", { action, errorCode: snapshot.errorCode });
      return;
    }
    options.logger.info("[app-update]", {
      action,
      phase: snapshot.phase,
      latestVersion: snapshot.latestVersion,
      assetName: snapshot.assetName,
    });
  };

  const reconcileScheduler = (enabled: boolean) => {
    if (!app.isPackaged) return;
    if (enabled) {
      if (!stopScheduler) {
        stopScheduler = startAppUpdateScheduler(
          { ...controller, check: controller.checkForBackground },
          { shouldAutoCheck: async () => (await readUpdatePreferences()).autoCheckAppUpdates },
        );
      }
      return;
    }
    if (stopScheduler) {
      stopScheduler();
      stopScheduler = null;
    }
  };

  if (app.isPackaged) {
    void readUpdatePreferences().then((prefs) => {
      if (explicitAutoCheckOverride !== null) return;
      reconcileScheduler(prefs.autoCheckAppUpdates);
    });
  }

  ipcMain.handle(PlatformChannels.GetAppUpdateState, () => controller.snapshot());
  ipcMain.handle(PlatformChannels.CheckAppUpdate, async () => {
    const snapshot = await controller.check();
    logResult("check", snapshot);
    return snapshot;
  });
  ipcMain.handle(PlatformChannels.DownloadAppUpdate, async () => {
    const snapshot = await controller.downloadAndInstall();
    logResult("install", snapshot);
    return snapshot;
  });

  return {
    syncPreferences(patch) {
      if (typeof patch.autoCheckAppUpdates === "boolean") {
        explicitAutoCheckOverride = patch.autoCheckAppUpdates;
        reconcileScheduler(patch.autoCheckAppUpdates);
        options.logger.info("[app-update] autoCheckAppUpdates synced", {
          autoCheckAppUpdates: patch.autoCheckAppUpdates,
        });
      }
      if (typeof patch.includePrereleaseUpdates === "boolean") {
        controller.syncChannel(patch.includePrereleaseUpdates);
        options.logger.info("[app-update] includePrereleaseUpdates synced", {
          includePrereleaseUpdates: patch.includePrereleaseUpdates,
        });
      }
    },
  };
}
