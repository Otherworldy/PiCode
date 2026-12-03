import { createHash } from "node:crypto";
import { lstat, readdir, unlink } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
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
  type ReleaseAssetCandidate,
} from "@picode/shared";
import { AppUpdateAborted, downloadReleaseAsset } from "./downloadReleaseAsset.js";

const PROGRESS_INTERVAL_MS = 200;
const CACHE_FILE = /^([vV]?[\w.+-]+)_([\da-f]{64})\.(?:exe|dmg|appimage)(\.[\da-f-]{36}\.part)?$/i;

export interface AppUpdatePreferences {
  includePrereleaseUpdates?: boolean;
}

export interface AppUpdateControllerDeps {
  currentVersion: string;
  runtime: AppUpdateRuntime;
  isPackaged: boolean;
  repository?: string;
  cacheDir: string;
  runningAppImagePath?: string;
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
  let checkOperation: Promise<AppUpdateSnapshot | undefined> | undefined;
  let startupCleanup: Promise<void> | undefined;
  let downloadOperation: Promise<AppUpdateSnapshot> | null = null;
  let installOperation: Promise<AppUpdateSnapshot> | null = null;
  let lastProgressAt = 0;
  let lastIncludePrerelease: boolean | null = null;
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

  const installInProgress = () =>
    snapshot.phase === "installing" ||
    snapshot.installKind === "quit-for-installer" ||
    snapshot.installKind === "relaunch";

  const resetAsset = () => {
    abort?.abort();
    abort = undefined;
    // 旧操作未退出时就释放引用，避免吞掉新版本的下载或安装请求。
    downloadOperation = null;
    installOperation = null;
    assetUrl = undefined;
    assetSize = 0;
    filePath = undefined;
  };

  const syncChannel = (includePrerelease: boolean): void => {
    const normalized = Boolean(includePrerelease);
    if (installInProgress() || lastIncludePrerelease === normalized) return;
    lastIncludePrerelease = normalized;
    generation += 1;
    checkOperation = undefined;
    resetAsset();
    if (snapshot.phase !== "idle") {
      publish({ phase: "idle", currentVersion: deps.currentVersion });
    }
  };

  const checkForBackground = (): Promise<AppUpdateSnapshot | undefined> => {
    if (checkOperation) return checkOperation;
    if (installInProgress() || (installOperation && snapshot.phase === "downloaded")) {
      return Promise.resolve(snapshot);
    }
    const operation = runCheck().finally(() => {
      if (checkOperation === operation) checkOperation = undefined;
    });
    checkOperation = operation;
    return operation;
  };

  const runCheck = async (): Promise<AppUpdateSnapshot | undefined> => {
    const currentGeneration = ++generation;
    const stillChecking = () => currentGeneration === generation && !installInProgress();
    const startChecking = () => {
      resetAsset();
      publish({ phase: "checking", currentVersion: deps.currentVersion });
    };
    if (snapshot.phase !== "downloaded") startChecking();
    if (deps.isPackaged) await (startupCleanup ??= pruneUpdateCache(deps));
    let includePrerelease = false;
    try {
      includePrerelease = Boolean((await deps.readUpdatePreferences?.())?.includePrereleaseUpdates);
    } catch {
      includePrerelease = false;
    }
    if (!stillChecking()) return;
    const readyPath =
      snapshot.phase === "downloaded" && lastIncludePrerelease === includePrerelease
        ? filePath
        : undefined;
    const readyDownload =
      readyPath && (await completedFileExists(readyPath, assetSize, deps.fileExists));
    if (!stillChecking()) return;
    if (!readyDownload && snapshot.phase !== "checking") startChecking();
    lastIncludePrerelease = includePrerelease;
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
      if (!stillChecking()) return;
      if (response.status === 404) {
        resetAsset();
        return fail("no-release");
      }
      if (!response.ok) return readyDownload ? snapshot : fail("network");
      const payload: unknown = await response.json();
      if (!stillChecking()) return;
      const release = includePrerelease
        ? readGitHubReleases(payload, { includePrerelease: true })
        : readGitHubLatestRelease(payload);
      // 正式版通道双保险：即使上游意外返回 prerelease 也按无正式版跳过。
      if (!release || (!includePrerelease && release.isPrerelease)) {
        // 测试版通道读列表为空（无任何非草稿发布）属于 no-release，而非网络异常。
        if ((includePrerelease && Array.isArray(payload)) || release?.isPrerelease) {
          resetAsset();
          return fail("no-release");
        }
        return readyDownload ? snapshot : fail("network");
      }
      if (compareAppUpdateVersions(deps.currentVersion, release.version) >= 0) {
        generation += 1;
        resetAsset();
        publish({
          phase: "upToDate",
          currentVersion: deps.currentVersion,
          latestVersion: release.version,
          isPrerelease: release.isPrerelease,
        });
        return snapshot;
      }
      const asset = selectReleaseAsset(release.assets, deps.runtime);
      if (!asset || !asset.size) {
        generation += 1;
        resetAsset();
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
      const target = updateCachePath(deps, includePrerelease, release.version, asset);
      if (readyDownload && target === readyPath) return snapshot;
      // 重启后没有内存快照，按当前发布选中的资产找回已经原子提交的完整包。
      const cached = deps.isPackaged && (await completedFileExists(target, asset.size));
      if (!stillChecking()) return;
      generation += 1;
      resetAsset();
      filePath = target;
      assetUrl = asset.url;
      assetSize = asset.size;
      publish({
        phase: cached ? "downloaded" : "available",
        currentVersion: deps.currentVersion,
        latestVersion: release.version,
        isPrerelease: release.isPrerelease,
        notes: release.notes,
        assetName: asset.name,
      });
      return snapshot;
    } catch {
      if (!stillChecking()) return;
      return readyDownload ? snapshot : fail("network");
    }
  };

  const download = (): Promise<AppUpdateSnapshot> => {
    if (installInProgress()) return Promise.resolve(snapshot);
    if (downloadOperation) return downloadOperation;
    const operation = runDownload().finally(() => {
      if (downloadOperation === operation) downloadOperation = null;
    });
    downloadOperation = operation;
    return operation;
  };

  const downloadAndInstall = (): Promise<AppUpdateSnapshot> => {
    if (installInProgress()) return Promise.resolve(snapshot);
    if (installOperation) return installOperation;
    if (checkOperation) {
      const target = filePath;
      return checkOperation.then((checked) =>
        checked?.phase === "downloaded" && filePath === target ? downloadAndInstall() : snapshot,
      );
    }
    const currentGeneration = generation;
    const target = filePath;
    // 安装意图只跟随本轮检查选中的包，旧下载结束时不能接管新版本。
    const operation = download()
      .then((result) => {
        if (
          currentGeneration !== generation ||
          result !== snapshot ||
          result.phase !== "downloaded" ||
          !target
        ) {
          return snapshot;
        }
        return installDownloaded(target, currentGeneration);
      })
      .finally(() => {
        if (installOperation === operation) installOperation = null;
      });
    installOperation = operation;
    return operation;
  };

  const runDownload = async (): Promise<AppUpdateSnapshot> => {
    if (!deps.isPackaged) return fail("unpackaged");
    if (snapshot.phase === "checking") return snapshot;
    if (!assetUrl || !filePath) return fail("no-asset");
    const currentGeneration = generation;
    const target = filePath;
    if (snapshot.phase === "downloaded") {
      const exists = await completedFileExists(target, assetSize, deps.fileExists);
      if (currentGeneration !== generation || filePath !== target) return snapshot;
      if (exists) return snapshot;
    }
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
    publish({
      ...snapshot,
      phase: "downloaded",
      receivedBytes: undefined,
      totalBytes: undefined,
      errorCode: undefined,
    });
    return snapshot;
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
    check: async () => (await checkForBackground()) ?? snapshot,
    checkForBackground,
    download,
    downloadAndInstall,
    syncChannel,
  };
}

function updateCachePath(
  deps: AppUpdateControllerDeps,
  includePrerelease: boolean,
  version: string,
  asset: ReleaseAssetCandidate,
): string {
  const key = createHash("sha256")
    .update(
      JSON.stringify([
        deps.runtime.platform,
        deps.runtime.arch,
        includePrerelease,
        version,
        asset.id,
        asset.name,
        asset.url,
        asset.size,
      ]),
    )
    .digest("hex");
  const versionPrefix = /^[vV]?\d[\w.+-]{0,47}$/.test(version) ? version : "unknown";
  return join(deps.cacheDir, `${versionPrefix}_${key}${extname(asset.name)}`);
}

async function pruneUpdateCache(deps: AppUpdateControllerDeps): Promise<void> {
  const entries = await readdir(deps.cacheDir, { withFileTypes: true }).catch(() => []);
  const runningImage = deps.runningAppImagePath ? resolve(deps.runningAppImagePath) : undefined;
  await Promise.all(
    entries.map(async (entry) => {
      if (!entry.isFile()) return;
      const match = CACHE_FILE.exec(entry.name);
      if (!match) return;
      const path = join(deps.cacheDir, entry.name);
      if (runningImage === resolve(path)) return;
      const version = match[1]!;
      if (
        match[3] ||
        (version !== "unknown" && compareAppUpdateVersions(version, deps.currentVersion) <= 0)
      ) {
        await unlink(path).catch(() => undefined);
      }
    }),
  );
}

async function completedFileExists(
  filePath: string,
  expectedSize: number,
  fileExists?: AppUpdateControllerDeps["fileExists"],
): Promise<boolean> {
  if (fileExists) return fileExists(filePath);
  const stats = await lstat(filePath).catch(() => undefined);
  return Boolean(
    stats?.isFile() && stats.size > 0 && (!expectedSize || stats.size === expectedSize),
  );
}
