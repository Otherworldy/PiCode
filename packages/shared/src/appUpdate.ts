import { compareSemverVersions } from "./forceUpdate.js";

/** 桌面「关于」页检查的公开 GitHub 仓库。 */
export const APP_UPDATE_GITHUB_REPOSITORY = "Otherworldy/PiCode";

export type AppUpdatePhase =
  | "idle"
  | "checking"
  | "upToDate"
  | "available"
  | "downloading"
  | "downloaded"
  | "installing"
  | "error";

export type AppUpdateErrorCode =
  | "no-release"
  | "network"
  | "no-asset"
  | "unpackaged"
  | "download-failed"
  | "install-failed";

/** quit：安装程序接替当前进程。opened：只打开安装盘。relaunch：替换后重启。 */
export type AppUpdateInstallKind = "quit-for-installer" | "opened-installer" | "relaunch";

export interface AppUpdateSnapshot {
  phase: AppUpdatePhase;
  currentVersion: string;
  latestVersion?: string;
  /** 候选发布是否为测试版本（GitHub Release prerelease）。 */
  isPrerelease?: boolean;
  notes?: string;
  assetName?: string;
  receivedBytes?: number;
  totalBytes?: number;
  errorCode?: AppUpdateErrorCode;
  installKind?: AppUpdateInstallKind;
}

export interface ReleaseAssetCandidate {
  id?: number;
  name: string;
  url: string;
  size: number;
}

export interface AppUpdateRuntime {
  platform: string;
  arch: string;
}

export interface GitHubLatestRelease {
  version: string;
  isPrerelease: boolean;
  notes: string;
  assets: ReleaseAssetCandidate[];
}

const NOTES_LIMIT = 4000;

export function githubLatestReleaseUrl(repository = APP_UPDATE_GITHUB_REPOSITORY): string {
  const [owner, repo] = repository.split("/");
  if (!owner || !repo) {
    throw new Error(`Invalid GitHub repository: ${repository}`);
  }
  return `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases/latest`;
}

export function githubReleasesListUrl(
  repository = APP_UPDATE_GITHUB_REPOSITORY,
  perPage = 20,
): string {
  const [owner, repo] = repository.split("/");
  if (!owner || !repo) {
    throw new Error(`Invalid GitHub repository: ${repository}`);
  }
  const normalizedPerPage = Math.max(1, Math.min(100, Math.floor(perPage)));
  return `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases?per_page=${normalizedPerPage}`;
}

export function compareNumericVersions(left: string, right: string): number {
  const a = numericParts(left);
  const b = numericParts(right);
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const diff = (a[index] ?? 0) - (b[index] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/**
 * 完整 SemVer 版本比较（支持 prerelease，如 5.0.0 > 5.0.0-beta.2 > 5.0.0-beta.1 > 4.0.0）。
 * 非标准版本号兜底回落纯数字比较，避免异常标签导致比较崩溃。
 */
export function compareAppUpdateVersions(left: string, right: string): number {
  const semver = compareSemverVersions(left, right);
  return semver !== null ? semver : compareNumericVersions(left, right);
}

export function readGitHubLatestRelease(payload: unknown): GitHubLatestRelease | null {
  if (!payload || typeof payload !== "object") return null;
  const record = payload as Record<string, unknown>;
  if (record.draft === true) return null;
  if (typeof record.tag_name !== "string" || record.tag_name.trim().length === 0) return null;
  const notes = typeof record.body === "string" ? record.body.slice(0, NOTES_LIMIT) : "";
  const assets = Array.isArray(record.assets)
    ? record.assets.flatMap((asset) => {
        if (!asset || typeof asset !== "object") return [];
        const item = asset as Record<string, unknown>;
        if (typeof item.name !== "string" || typeof item.browser_download_url !== "string") {
          return [];
        }
        if (!item.browser_download_url.startsWith("https://")) return [];
        const size =
          typeof item.size === "number" && Number.isSafeInteger(item.size) && item.size > 0
            ? item.size
            : 0;
        const id =
          typeof item.id === "number" && Number.isSafeInteger(item.id) ? item.id : undefined;
        return [
          {
            ...(id !== undefined ? { id } : {}),
            name: item.name,
            url: item.browser_download_url,
            size,
          },
        ];
      })
    : [];
  return {
    version: record.tag_name.trim(),
    isPrerelease: record.prerelease === true,
    notes,
    assets,
  };
}

/** 从 GitHub Releases 列表中按通道筛选并选出 SemVer 最高的发布（始终忽略 draft）。 */
export function readGitHubReleases(
  payload: unknown,
  options: { includePrerelease: boolean },
): GitHubLatestRelease | null {
  if (!Array.isArray(payload)) return null;
  let best: GitHubLatestRelease | null = null;
  for (const item of payload) {
    const parsed = readGitHubLatestRelease(item);
    if (!parsed) continue;
    if (!options.includePrerelease && parsed.isPrerelease) continue;
    if (!best || compareAppUpdateVersions(parsed.version, best.version) > 0) {
      best = parsed;
    }
  }
  return best;
}

export function selectReleaseAsset(
  assets: readonly ReleaseAssetCandidate[],
  runtime: AppUpdateRuntime,
): ReleaseAssetCandidate | null {
  const rule = INSTALLER_RULES[runtime.platform];
  const arch = archPattern(runtime.arch);
  if (!rule || !arch) return null;
  const matches = assets.filter((asset) => {
    const name = asset.name.toLowerCase();
    return name.includes(rule.marker) && name.endsWith(rule.extension) && arch.test(asset.name);
  });
  matches.sort((left, right) => scoreAsset(right.name) - scoreAsset(left.name));
  return matches[0] ?? null;
}

const INSTALLER_RULES: Record<string, { marker: string; extension: string }> = {
  win32: { marker: "-win-", extension: ".exe" },
  darwin: { marker: "-mac-", extension: ".dmg" },
  linux: { marker: "-linux-", extension: ".appimage" },
};

function numericParts(version: string): number[] {
  const core = version.trim().replace(/^v/i, "").split("-")[0] ?? "";
  return core.split(".").map((part) => {
    const match = /^(\d+)/.exec(part);
    return match ? Number(match[1] ?? "0") : 0;
  });
}

function archPattern(arch: string): RegExp | null {
  if (arch === "x64") return /(?:^|[-_])(?:x64|x86_64|amd64)(?:[-_.]|$)/i;
  if (arch === "arm64") return /(?:^|[-_])(?:arm64|aarch64)(?:[-_.]|$)/i;
  if (!/^[A-Za-z0-9]+$/.test(arch)) return null;
  return new RegExp(`(?:^|[-_])${arch}(?:[-_.]|$)`, "i");
}

function scoreAsset(name: string): number {
  return name.includes("_TEST") ? 0 : 1;
}
