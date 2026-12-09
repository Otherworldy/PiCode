import { isRecord } from "../validation.js";

/**
 * 原生插件 Git 只读切面（task 4.3 的 DTO/SDK 契约基础）。
 *
 * 只发布语义：一条 `workspace.git.read` 能力、两个有界视图（状态/单文件差异）、
 * 上限常量与纯校验器。这里不读仓库、不拼 git 命令、不接触文件系统；工作区由宿主从
 * 当前附件的用户选区推导，插件既不能指定也不能覆盖。
 *
 * 两套路径口径刻意不同：
 * - 条目路径（状态摘要里的 `path`）只做包含性检查，合法文件名里的 `..`/`~`/`:` 字符保留。
 * - 选择器路径（`view: "diff"` 的 `path`）额外拒绝 ref/rev 形态，避免同一字符串有两种解释。
 */

/** 该能力唯一覆盖状态与差异两种读取；扩大读取面的是选择器自由度，不是视图数量。 */
export const PLUGIN_GIT_READ_CAPABILITY = "workspace.git.read";
export const PLUGIN_GIT_READ_CONTRACT_VERSION = 1;

/** 宿主与作者共用的硬上限；两侧只有这一份口径。 */
export const PLUGIN_GIT_READ_LIMITS = {
  /** 工作区相对路径的字符上限。 */
  maxPathChars: 400,
  /** 一次状态读取交付的变更条目上限（超出截断并标记）。 */
  maxStatusChanges: 200,
  /** 分支名、跟踪分支名的字符上限。 */
  maxLabelChars: 200,
  /** ahead/behind 等计数的上限：超过按错误拒绝，不伪装成事实。 */
  maxCommitDistance: 1_000_000,
  /** 单次差异交付的补丁字节上限（超出在行边界截断并标记）。 */
  maxPatchBytes: 65_536,
  /** 差异摘要文本的字符上限。 */
  maxDiffSummaryChars: 500,
} as const;

export interface PluginGitReadCapabilityDescriptor {
  id: typeof PLUGIN_GIT_READ_CAPABILITY;
  contractVersion: number;
  scope: "workspace";
  access: "read";
}

export const PLUGIN_GIT_READ_CAPABILITY_DESCRIPTOR: PluginGitReadCapabilityDescriptor = {
  access: "read",
  contractVersion: PLUGIN_GIT_READ_CONTRACT_VERSION,
  id: PLUGIN_GIT_READ_CAPABILITY,
  scope: "workspace",
};

export const PLUGIN_GIT_READ_VIEWS = ["status", "diff","head"] as const;
export type PluginGitReadView = (typeof PLUGIN_GIT_READ_VIEWS)[number];

/**
 * 插件能说的全部内容：视图加一个路径选择器。
 *
 * 没有工作区、命令、argv、ref、rev、分支、commit、glob 或 pathspec 字段——出现即拒绝，
 * 宿主因此不需要先拼命令再过滤。
 */
export type PluginGitReadRequest =
  | {view:"head"}
  | { view: "status" }
  | { view: "diff"; path: string; staged: boolean };

export type PluginGitReadRequestParse =
  | { request: PluginGitReadRequest; problem?: undefined }
  | { request?: undefined; problem: string };

const CONTROL_CHARS_PATTERN = /[\u0000-\u001f\u007f-\u009f]/u;
const DRIVE_PREFIX_PATTERN = /^[A-Za-z]:/u;
const REF_LIKE_SELECTOR_PATTERN = /(\.\.|[\^~]|@\{)/u;

/** 包含性检查：必须是工作区相对 POSIX 路径，不能逃离根目录。 */
export function isPluginGitWorkspaceRelativePath(value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (value.length === 0 || value.length > PLUGIN_GIT_READ_LIMITS.maxPathChars) return false;
  if (value.trim() !== value) return false;
  if (value.includes("\\")) return false;
  if (CONTROL_CHARS_PATTERN.test(value)) return false;
  if (DRIVE_PREFIX_PATTERN.test(value)) return false;
  if (value.startsWith("/") || value.startsWith("-")) return false;
  if (value.endsWith("/")) return false;
  return value.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

/** 选择器检查：在包含性之上再拒绝 ref/rev 与选项形态。 */
export function isPluginGitReadSelectorPath(value: unknown): value is string {
  if (!isPluginGitWorkspaceRelativePath(value)) return false;
  if (value.startsWith(":")) return false;
  return !REF_LIKE_SELECTOR_PATTERN.test(value);
}

function unknownFieldProblem(
  value: Record<string, unknown>,
  allowed: readonly string[],
): string | undefined {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) return `git read payload has unknown field ${JSON.stringify(key)}`;
  }
  return undefined;
}

function isBoundedCount(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= PLUGIN_GIT_READ_LIMITS.maxCommitDistance
  );
}

function boundedLabel(value: unknown): string | null | undefined {
  if (value === null) return null;
  if (typeof value !== "string") return undefined;
  if (value.length === 0 || value.length > PLUGIN_GIT_READ_LIMITS.maxLabelChars) return undefined;
  if (value.trim() !== value) return undefined;
  if (CONTROL_CHARS_PATTERN.test(value)) return undefined;
  return value;
}

function textBytes(text: string): number {
  return new TextEncoder().encode(text).length;
}

/**
 * 在行边界上把补丁切到字节预算内；单行就超预算时按字符累加，绝不切断多字节字符。
 * 返回值永远是原补丁的前缀，宿主不需要再比对文本。
 */
function truncatePluginGitPatch(patch: string): {
  patch: string;
  bytes: number;
  truncated: boolean;
} {
  const maxBytes = PLUGIN_GIT_READ_LIMITS.maxPatchBytes;
  if (textBytes(patch) <= maxBytes) {
    return { bytes: textBytes(patch), patch, truncated: false };
  }
  let lineBoundary = "";
  let lineBoundaryBytes = 0;
  for (const line of patch.split("\n")) {
    const bytes = textBytes(`${line}\n`);
    if (lineBoundaryBytes + bytes > maxBytes) break;
    lineBoundary += `${line}\n`;
    lineBoundaryBytes += bytes;
  }
  if (lineBoundary.length > 0) {
    return { bytes: lineBoundaryBytes, patch: lineBoundary, truncated: true };
  }
  let partial = "";
  let partialBytes = 0;
  for (const char of patch) {
    const bytes = textBytes(char);
    if (partialBytes + bytes > maxBytes) break;
    partial += char;
    partialBytes += bytes;
  }
  return { bytes: partialBytes, patch: partial, truncated: true };
}

const STATUS_REQUEST_FIELDS = ["view"] as const;
const DIFF_REQUEST_FIELDS = ["path", "staged", "view"] as const;

/** 宿主侧校验插件选择器：字段集合是精确白名单，路径必须落在工作区内。 */
export function parsePluginGitReadRequest(raw: unknown): PluginGitReadRequestParse {
  if (!isRecord(raw)) return { problem: "git read request must be a JSON object" };
  const view = raw.view;
  if (typeof view !== "string" || !(PLUGIN_GIT_READ_VIEWS as readonly string[]).includes(view)) {
    return { problem: `unsupported git read view ${JSON.stringify(raw.view)}` };
  }
  if (view === "status"||view==="head") {
    const unknown = unknownFieldProblem(raw, STATUS_REQUEST_FIELDS);
    if (unknown) return { problem: unknown };
    return {request:{view}};
  }
  const unknown = unknownFieldProblem(raw, DIFF_REQUEST_FIELDS);
  if (unknown) return { problem: unknown };
  if (!isPluginGitReadSelectorPath(raw.path)) {
    return { problem: "git diff request requires a workspace-relative path selector" };
  }
  const staged = raw.staged ?? false;
  if (typeof staged !== "boolean") {
    return { problem: "git diff request staged must be a boolean" };
  }
  return { request: { path: raw.path, staged, view: "diff" } };
}

export type PluginGitRepositoryAvailability = "available" | "unavailable";
export type PluginGitHeadRefType = "branch" | "detached";
export type PluginGitChangeKind = "modified" | "added" | "deleted" | "renamed";
export type PluginGitChangeSection = "staged" | "unstaged" | "untracked" | "conflicted";

const REPOSITORY_AVAILABILITIES: readonly PluginGitRepositoryAvailability[] = [
  "available",
  "unavailable",
];
const HEAD_REF_TYPES: readonly PluginGitHeadRefType[] = ["branch", "detached"];
const CHANGE_KINDS: readonly PluginGitChangeKind[] = ["modified", "added", "deleted", "renamed"];
const CHANGE_SECTIONS: readonly PluginGitChangeSection[] = [
  "staged",
  "unstaged",
  "untracked",
  "conflicted",
];

/** 完整计数；截断只作用于 `changes` 数组，计数仍是整仓事实。 */
export interface PluginGitChangeTotals {
  changed: number;
  staged: number;
  unstaged: number;
  untracked: number;
  conflicted: number;
}

export interface PluginGitChangeSummary {
  path: string;
  kind: PluginGitChangeKind;
  section: PluginGitChangeSection;
  added: number;
  removed: number;
}

export interface PluginGitStatusSummary {
  repository: PluginGitRepositoryAvailability;
  headRefType: PluginGitHeadRefType;
  branchName: string | null;
  trackingBranchName: string | null;
  ahead: number;
  behind: number;
  dirty: boolean;
  totals: PluginGitChangeTotals;
  changes: PluginGitChangeSummary[];
  truncated: boolean;
}

export type PluginGitStatusBound =
  | { summary: PluginGitStatusSummary; problem?: undefined }
  | { summary?: undefined; problem: string };

const STATUS_SUMMARY_FIELDS = [
  "repository",
  "headRefType",
  "branchName",
  "trackingBranchName",
  "ahead",
  "behind",
  "dirty",
  "totals",
  "changes",
  "truncated",
] as const;
const TOTALS_FIELDS = ["changed", "staged", "unstaged", "untracked", "conflicted"] as const;
const CHANGE_FIELDS = ["path", "kind", "section", "added", "removed"] as const;

function enumProblem<T extends string>(
  label: string,
  value: unknown,
  allowed: readonly T[],
): string | undefined {
  return typeof value === "string" && (allowed as readonly string[]).includes(value)
    ? undefined
    : `${label} must be one of ${allowed.join(", ")}`;
}

function boundTotals(raw: unknown): PluginGitChangeTotals | string {
  if (!isRecord(raw)) return "git status totals must be a JSON object";
  const unknown = unknownFieldProblem(raw, TOTALS_FIELDS);
  if (unknown) return unknown;
  const totals = {} as PluginGitChangeTotals;
  for (const key of TOTALS_FIELDS) {
    if (!isBoundedCount(raw[key])) {
      return `git status totals.${key} must be a non-negative count within ${PLUGIN_GIT_READ_LIMITS.maxCommitDistance}`;
    }
    totals[key] = raw[key];
  }
  return totals;
}

function boundChange(raw: unknown): PluginGitChangeSummary | string {
  if (!isRecord(raw)) return "git status change must be a JSON object";
  const unknown = unknownFieldProblem(raw, CHANGE_FIELDS);
  if (unknown) return unknown;
  if (!isPluginGitWorkspaceRelativePath(raw.path)) {
    return "git status change path must be a workspace-relative path";
  }
  const kindProblem = enumProblem("git status change kind", raw.kind, CHANGE_KINDS);
  if (kindProblem) return kindProblem;
  const sectionProblem = enumProblem("git status change section", raw.section, CHANGE_SECTIONS);
  if (sectionProblem) return sectionProblem;
  const added = raw.added;
  if (!isBoundedCount(added)) {
    return `git status change added must be a non-negative count within ${PLUGIN_GIT_READ_LIMITS.maxCommitDistance}`;
  }
  const removed = raw.removed;
  if (!isBoundedCount(removed)) {
    return `git status change removed must be a non-negative count within ${PLUGIN_GIT_READ_LIMITS.maxCommitDistance}`;
  }
  return {
    added,
    kind: raw.kind as PluginGitChangeKind,
    path: raw.path,
    removed,
    section: raw.section as PluginGitChangeSection,
  };
}

/**
 * 形态校验 + 列表截断。列表与字节按上限截断并标记，标量越界与自洽错误按错误拒绝：
 * 前者是「部分事实 + 明说被截断」，后者是宿主映射 bug，不能伪装成事实。
 */
export function boundPluginGitStatusSummary(raw: unknown): PluginGitStatusBound {
  if (!isRecord(raw)) return { problem: "git status summary must be a JSON object" };
  const unknown = unknownFieldProblem(raw, STATUS_SUMMARY_FIELDS);
  if (unknown) return { problem: unknown };
  const repositoryProblem = enumProblem(
    "git status repository",
    raw.repository,
    REPOSITORY_AVAILABILITIES,
  );
  if (repositoryProblem) return { problem: repositoryProblem };
  const headRefProblem = enumProblem("git status headRefType", raw.headRefType, HEAD_REF_TYPES);
  if (headRefProblem) return { problem: headRefProblem };
  const branchName = boundedLabel(raw.branchName);
  if (branchName === undefined) return { problem: "git status branchName must be null or a bounded string" };
  const trackingBranchName = boundedLabel(raw.trackingBranchName);
  if (trackingBranchName === undefined) {
    return { problem: "git status trackingBranchName must be null or a bounded string" };
  }
  const ahead = raw.ahead;
  if (!isBoundedCount(ahead)) {
    return {
      problem: `git status ahead must be a non-negative count within ${PLUGIN_GIT_READ_LIMITS.maxCommitDistance}`,
    };
  }
  const behind = raw.behind;
  if (!isBoundedCount(behind)) {
    return {
      problem: `git status behind must be a non-negative count within ${PLUGIN_GIT_READ_LIMITS.maxCommitDistance}`,
    };
  }
  if (typeof raw.dirty !== "boolean") return { problem: "git status dirty must be a boolean" };
  if (typeof raw.truncated !== "boolean") return { problem: "git status truncated must be a boolean" };
  const totals = boundTotals(raw.totals);
  if (typeof totals === "string") return { problem: totals };
  if (!Array.isArray(raw.changes)) return { problem: "git status changes must be an array" };
  const changes: PluginGitChangeSummary[] = [];
  for (const entry of raw.changes) {
    const change = boundChange(entry);
    if (typeof change === "string") return { problem: change };
    changes.push(change);
  }
  const capped = changes.slice(0, PLUGIN_GIT_READ_LIMITS.maxStatusChanges);
  const truncated = raw.truncated || capped.length < changes.length;
  const consistent = truncated ? totals.changed >= capped.length : totals.changed === capped.length;
  if (!consistent) {
    return {
      problem: truncated
        ? "git status totals.changed must cover the delivered changes"
        : "git status totals.changed must match the delivered changes when not truncated",
    };
  }
  return {
    summary: {
      ahead,
      behind,
      branchName,
      changes: capped,
      dirty: raw.dirty,
      headRefType: raw.headRefType as PluginGitHeadRefType,
      repository: raw.repository as PluginGitRepositoryAvailability,
      totals,
      trackingBranchName,
      truncated,
    },
  };
}

export type PluginGitDiffAvailability = "patch" | "binary" | "truncated" | "unavailable";

/**
 * 一次读取只交付一个文件的一份差异，且不携带整文件正文：
 * 读正文是 `workspace.files.read` 的职责，塞进来会让「有界」失效。
 */
export interface PluginGitDiffSummary {
  path: string;
  staged: boolean;
  availability: PluginGitDiffAvailability;
  patch: string | null;
  patchBytes: number;
  added: number;
  removed: number;
  summary: string | null;
}

export type PluginGitDiffBound =
  | { diff: PluginGitDiffSummary; problem?: undefined }
  | { diff?: undefined; problem: string };

const DIFF_AVAILABILITIES: readonly PluginGitDiffAvailability[] = [
  "patch",
  "binary",
  "truncated",
  "unavailable",
];
const DIFF_SUMMARY_FIELDS = [
  "path",
  "staged",
  "availability",
  "patch",
  "patchBytes",
  "added",
  "removed",
  "summary",
] as const;

function boundDiffSummaryText(value: unknown): string | null | undefined {
  if (value === null) return null;
  if (typeof value !== "string") return undefined;
  if (value.length === 0 || value.length > PLUGIN_GIT_READ_LIMITS.maxDiffSummaryChars) return undefined;
  if (value.trim() !== value) return undefined;
  if (CONTROL_CHARS_PATTERN.test(value)) return undefined;
  return value;
}

/** 形态校验 + 补丁字节截断；补丁按行边界切，`patchBytes` 始终是实际交付长度。 */
export function boundPluginGitDiffSummary(raw: unknown): PluginGitDiffBound {
  if (!isRecord(raw)) return { problem: "git diff summary must be a JSON object" };
  const unknown = unknownFieldProblem(raw, DIFF_SUMMARY_FIELDS);
  if (unknown) return { problem: unknown };
  if (!isPluginGitReadSelectorPath(raw.path)) {
    return { problem: "git diff path must be a workspace-relative path selector" };
  }
  if (typeof raw.staged !== "boolean") return { problem: "git diff staged must be a boolean" };
  const availabilityProblem = enumProblem(
    "git diff availability",
    raw.availability,
    DIFF_AVAILABILITIES,
  );
  if (availabilityProblem) return { problem: availabilityProblem };
  const availability = raw.availability as PluginGitDiffAvailability;
  if (raw.patch !== null && typeof raw.patch !== "string") {
    return { problem: "git diff patch must be a string or null" };
  }
  const patchBytes = raw.patchBytes;
  if (!isBoundedCount(patchBytes)) {
    return { problem: "git diff patchBytes must be a non-negative count" };
  }
  const added = raw.added;
  if (!isBoundedCount(added)) {
    return { problem: "git diff added must be a non-negative count" };
  }
  const removed = raw.removed;
  if (!isBoundedCount(removed)) {
    return { problem: "git diff removed must be a non-negative count" };
  }
  const summary = boundDiffSummaryText(raw.summary);
  if (summary === undefined) {
    return {
      problem: `git diff summary must be null or a string within ${PLUGIN_GIT_READ_LIMITS.maxDiffSummaryChars} characters`,
    };
  }
  const patch = raw.patch;
  if (patch === null) {
    if (patchBytes !== 0) return { problem: "git diff patchBytes must be 0 when no patch is delivered" };
    if (availability === "patch") return { problem: "git diff availability patch requires a patch" };
    return {
      diff: {
        added,
        availability,
        patch: null,
        patchBytes: 0,
        path: raw.path,
        removed,
        staged: raw.staged,
        summary,
      },
    };
  }
  if (availability === "binary" || availability === "unavailable") {
    return { problem: `git diff availability ${availability} cannot carry a patch` };
  }
  if (patchBytes !== textBytes(patch)) {
    return { problem: "git diff patchBytes must match the delivered patch" };
  }
  const bounded = truncatePluginGitPatch(patch);
  return {
    diff: {
      added,
      availability: bounded.truncated || availability === "truncated" ? "truncated" : "patch",
      patch: bounded.patch,
      patchBytes: bounded.bytes,
      path: raw.path,
      removed,
      staged: raw.staged,
      summary,
    },
  };
}