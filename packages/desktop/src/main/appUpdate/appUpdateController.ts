import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  compareAppUpdateVersions,
  githubLatestReleaseUrl,
  githubReleasesListUrl,
  readGitHubLatestRelease,
  readGitHubReleases,
  selectReleaseAsset,
  type AppUpdateErrorCode,
  type AppUpdateInstallKind,
  type AppUpdateRuntime,
  type AppUpdateSnapshot,
} from "@picode/shared";
import { AppUpdateAborted, downloadReleaseAsset } from "./downloadReleaseAsset.js";

const PROGRESS_INTERVAL_MS = 200;

export interface AppUpdatePreferences {
  includePrereleaseUpdates?: boolean;
}

export interface AppUpdateControllerDeps {
  currentVersion: string;
  runtime: AppUpdateRuntime;
  isPackaged: boolean;
  repository?: string;
  tempDir: string;
  fetchImpl?: typeof fetch;
  downloadImpl?: typeof downloadReleaseAsset;
  installImpl: (filePath: string) => Promise<AppUpdateInstallKind>;
  fileExists?: (filePath: string) => boolean;
  readUpdatePreferences?: () => Promise<AppUpdatePreferences> | AppUpdatePreferences;
  now?: () => number;
  broadcast?: (snapshot: AppUpdateSnapshot) => void;
}

export function createAppUpdateController(deps: AppUpdateControllerDeps) {
  let generation = 0;
  let assetUrl: string | undefined;
  let assetSize = 0;
  let filePath: string | undefined;
  let abort: AbortController | undefined;
  let downloadOperation: Promise<AppUpdateSnapshot> | null = null;
  let lastProgressAt = 0;
  let lastIncludePrerelease: boolean | null = null;
  let readyDownloadChannel: boolean | null = null;
  const fileExists = deps.fileExists ?? existsSync;
  let snapshot: AppUpdateSnapshot = {
    phase: "idle",
    currentVersion: deps.currentVersion,
  };

  const publish = (next: AppUpdateSnapshot) => {
    snapshot = next;
    deps.broadcast?.(snapshot);
  };

  const fail = (errorCode: AppUpdateErrorCode): AppUpdateSnapshot => {
    publish({
      ...snapshot,
      phase: "error",
      errorCode,
      receivedBytes: undefined,
      totalBytes: undefined,
    });
    return snapshot;
  };

  const syncChannel = (includePrerelease: boolean): void => {
    const normalized = Boolean(includePrerelease);
    // 正在安装时绝不打断，也不提前改写 lastIncludePrerelease，避免安装失败后滞留旧通道快照且无法再次同步。
    if (snapshot.phase === "installing") {
      return;
    }
    if (lastIncludePrerelease !== null && lastIncludePrerelease === normalized) {
      return;
    }
    lastIncludePrerelease = normalized;
    generation += 1;
    abort?.abort();
    abort = undefined;
    // 立即解除旧通道下载 Promise 引用，防止旧下载异步退出前吞掉新通道的 downloadAndInstall 点击。
    downloadOperation = null;
    assetUrl = undefined;
    assetSize = 0;
    filePath = undefined;
    readyDownloadChannel = null;
    if (snapshot.phase !== "idle") {
      publish({ phase: "idle", currentVersion: deps.currentVersion });
    }
  };

  const check = async (): Promise<AppUpdateSnapshot> => {
    generation += 1;
    const currentGeneration = generation;
    let includePrerelease = false;
    try {
      includePrerelease = Boolean((await deps.readUpdatePreferences?.())?.includePrereleaseUpdates);
    } catch {
      includePrerelease = false;
    }
    if (currentGeneration !== generation) return snapshot;
    lastIncludePrerelease = includePrerelease;
    // 只有同通道的已下载包才允许复用，防止从测试版切回正式版后仍恢复旧测试版安装包。
    const readyDownload =
      snapshot.phase === "downloaded" &&
      filePath &&
      readyDownloadChannel === includePrerelease &&
      fileExists(filePath)
        ? {
            snapshot: { ...snapshot },
            filePath,
            assetUrl,
            assetSize,
            channel: readyDownloadChannel,
          }
        : undefined;
    if (!readyDownload) {
      abort?.abort();
      abort = undefined;
      downloadOperation = null;
      assetUrl = undefined;
      assetSize = 0;
      filePath = undefined;
      readyDownloadChannel = null;
      publish({ phase: "checking", currentVersion: deps.currentVersion });
    }
    const restoreReadyDownload = (): AppUpdateSnapshot | undefined => {
      if (!readyDownload || currentGeneration !== generation) return undefined;
      assetUrl = readyDownload.assetUrl;
      assetSize = readyDownload.assetSize;
      filePath = readyDownload.filePath;
      readyDownloadChannel = readyDownload.channel;
      publish(readyDownload.snapshot);
      return snapshot;
    };
    try {
      const requestUrl = includePrerelease
        ? githubReleasesListUrl(deps.repository)
        : githubLatestReleaseUrl(deps.repository);
      const response = await (deps.fetchImpl ?? fetch)(requestUrl, {
        headers: {
          Accept: "application/vnd.github+json",
          "User-Agent": "PiCode",
          "X-GitHub-Api-Version": "2022-11-28",
        },
      });
      if (currentGeneration !== generation) return snapshot;
      if (response.status === 404) return restoreReadyDownload() ?? fail("no-release");
      if (!response.ok) return restoreReadyDownload() ?? fail("network");
      const payload: unknown = await response.json();
      if (currentGeneration !== generation) return snapshot;
      const release = includePrerelease
        ? readGitHubReleases(payload, { includePrerelease: true })
        : readGitHubLatestRelease(payload);
      // 正式版通道双保险：即使上游意外返回 prerelease 也按无正式版跳过。
      if (!release || (!includePrerelease && release.isPrerelease)) {
        // 测试版通道读列表为空（无任何非草稿发布）属于 no-release，而非网络异常。
        return (
          restoreReadyDownload() ??
          fail(
            (includePrerelease && Array.isArray(payload)) || release?.isPrerelease
              ? "no-release"
              : "network",
          )
        );
      }
      if (compareAppUpdateVersions(deps.currentVersion, release.version) >= 0) {
        publish({
          phase: "upToDate",
          currentVersion: deps.currentVersion,
          latestVersion: release.version,
          isPrerelease: release.isPrerelease,
        });
        return snapshot;
      }
      const asset = selectReleaseAsset(release.assets, deps.runtime);
      if (!asset) {
        publish({
          phase: "error",
          currentVersion: deps.currentVersion,
          latestVersion: release.version,
          isPrerelease: release.isPrerelease,
          notes: release.notes,
          errorCode: "no-asset",
        });
        return snapshot;
      }
      if (
        readyDownload &&
        readyDownload.snapshot.latestVersion === release.version &&
        readyDownload.snapshot.assetName === asset.name
      ) {
        return restoreReadyDownload() ?? snapshot;
      }
      assetUrl = asset.url;
      assetSize = asset.size;
      publish({
        phase: "available",
        currentVersion: deps.currentVersion,
        latestVersion: release.version,
        isPrerelease: release.isPrerelease,
        notes: release.notes,
        assetName: asset.name,
      });
      return snapshot;
    } catch {
      if (currentGeneration !== generation) return snapshot;
      return restoreReadyDownload() ?? fail("network");
    }
  };

  const download = (): Promise<AppUpdateSnapshot> => startTransfer(false);

  const downloadAndInstall = (): Promise<AppUpdateSnapshot> => startTransfer(true);

  const startTransfer = (installAfterDownload: boolean): Promise<AppUpdateSnapshot> => {
    let currentOp: Promise<AppUpdateSnapshot>;
    if (downloadOperation) {
      currentOp = downloadOperation;
    } else {
      currentOp = runDownloadAndInstall(installAfterDownload).finally(() => {
        if (downloadOperation === currentOp) {
          downloadOperation = null;
        }
      });
      downloadOperation = currentOp;
    }
    if (!installAfterDownload) return currentOp;
    return currentOp.then((result) => {
      if (result.phase !== "downloaded" || !filePath || result.installKind) return result;
      return installDownloaded(filePath, generation);
    });
  };

  const runDownloadAndInstall = async (
    installAfterDownload: boolean,
  ): Promise<AppUpdateSnapshot> => {
    if (!deps.isPackaged) return fail("unpackaged");
    if (!assetUrl || !snapshot.assetName || !snapshot.latestVersion) return fail("no-asset");
    if (snapshot.phase === "downloading" || snapshot.phase === "installing") return snapshot;
    const currentGeneration = generation;
    if (
      snapshot.phase === "downloaded" &&
      filePath &&
      fileExists(filePath) &&
      snapshot.installKind !== "quit-for-installer" &&
      snapshot.installKind !== "relaunch"
    ) {
      return installAfterDownload
        ? installDownloaded(filePath, currentGeneration)
        : snapshot;
    }
    const target = join(deps.tempDir, safeFileName(snapshot.latestVersion, snapshot.assetName));
    filePath = target;
    abort = new AbortController();
    publish({
      ...snapshot,
      phase: "downloading",
      errorCode: undefined,
      receivedBytes: 0,
      totalBytes: assetSize || undefined,
      installKind: undefined,
    });
    try {
      await (deps.downloadImpl ?? downloadReleaseAsset)({
        url: assetUrl,
        filePath: target,
        fallbackTotal: assetSize,
        fetchImpl: deps.fetchImpl,
        signal: abort.signal,
        onProgress: (received, total) => {
          if (currentGeneration !== generation) return;
          const now = deps.now?.() ?? Date.now();
          if (now - lastProgressAt < PROGRESS_INTERVAL_MS && received < total) return;
          lastProgressAt = now;
          publish({
            ...snapshot,
            phase: "downloading",
            receivedBytes: received,
            totalBytes: total,
          });
        },
      });
    } catch (error) {
      if (currentGeneration !== generation || error instanceof AppUpdateAborted) return snapshot;
      return fail("download-failed");
    }
    if (currentGeneration !== generation) return snapshot;
    readyDownloadChannel = lastIncludePrerelease;
    publish({
      ...snapshot,
      phase: "downloaded",
      receivedBytes: undefined,
      totalBytes: undefined,
      errorCode: undefined,
    });
    return installAfterDownload ? installDownloaded(target, currentGeneration) : snapshot;
  };

  const installDownloaded = async (
    target: string,
    currentGeneration: number,
  ): Promise<AppUpdateSnapshot> => {
    publish({ ...snapshot, phase: "installing", errorCode: undefined });
    try {
      const installKind = await deps.installImpl(target);
      if (currentGeneration !== generation) return snapshot;
      publish({ ...snapshot, phase: "downloaded", installKind, errorCode: undefined });
      return snapshot;
    } catch {
      if (currentGeneration !== generation) return snapshot;
      return fail("install-failed");
    }
  };

  return {
    snapshot: () => snapshot,
    check,
    download,
    downloadAndInstall,
    syncChannel,
  };
}

function safeFileName(version: string, assetName: string): string {
  const base = assetName.split(/[/\\]/).pop() ?? "update.bin";
  const cleaned = `${version}-${base}`.replace(/[^A-Za-z0-9._-]+/g, "_");
  return cleaned.length > 0 ? cleaned : "update.bin";
}
