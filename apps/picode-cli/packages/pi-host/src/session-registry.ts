import { execFile } from "node:child_process";
import { copyFile, lstat, mkdir, open, readdir, readFile, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import type { NativePluginToolBinding } from "@picode/contracts";
import { isRemoteWorkspaceIdentity } from "@picode/shared";
import { nativePluginRevoked, runHostNativePluginTool } from "./native-plugin-tool-host.js";
import type {
  ConversationDelta,
  DeliveryProfileName,
  SubagentProjectionState,
} from "@picode/shared/picode-protocol-v4";
import {
  WORKSPACE_MEMORY_DEFAULT_EXPIRY_DAYS,
  pruneExpiredWorkspaceMemories,
  readWorkspaceMemoryEnabled,
  readWorkspaceMemoryExpiryDays,
  readWorkspaceMemoryModel,
  resolveWorkspaceMemoryRoot,
} from "@picode/shared/node";
import {
  CommandBridge,
  piHostBlocksResidency,
  type SubmissionModel,
} from "./command-bridge.js";
import { createHostExtensionUi } from "./extension-ui-bridge.js";
import {
  isAnnotationReviewDone,
  isAnnotationReviewNotice,
  isPlannotatorReviewDismissed,
} from "./plan-review-signal.js";
import type { PluginGuiHub } from "./plugin-gui-hub.js";
import { ExtensionUiHost } from "./extension-ui-host.js";
import { HostQueue } from "./host-queue.js";
import { workspaceKey } from "./identity.js";
import { readPiJsonl, shouldApplyStoredSessionTitle } from "./jsonl-history.js";
import { readStoredSessionTitle } from "./jsonl-title-reader.js";
import {
  readScopedHistoryFile,
  readSessionHeader,
  readSessionHeaderId,
  sessionFileNameMatches,
} from "./session-file-lookup.js";
import {
  deliverPlannotatorSessionUrl,
  forgetPlannotatorSessionUrls,
  installPlannotatorEmbeddedBrowserRedirect,
  notePlannotatorBrowserSession,
  plannotatorSessionNotifyUrl,
  registerPlannotatorBrowserSession,
  setPlannotatorBrowserStreaming,
} from "./plannotator-browser-redirect.js";
import { UI_DESIGN_STATUS_KEY, UI_DESIGN_STATUS_TEXT } from "./ui-design-mode.js";
import { ensurePlannotatorAgentToolEnabled } from "./plannotator-agent-tool.js";
import {
  abortLiveSubagent,
  hasLiveSubagent,
  listLiveSubagents,
  type LiveSubagentOwner,
  setLiveSubagentModel,
  subagentControlWorks,
  subscribeLiveSubagents,
} from "./live-subagents.js";
import { listPiSubagentChildren, sessionIdFromPiJsonlName } from "./pi-subagent-index.js";
import {
  createSubagentHistory,
  subagentHistoryView,
  type SubagentHistoryView,
} from "./subagent-history-view.js";
import { mapThought } from "./model-delegate.js";
import { PiToV4Projector } from "./projector.js";
import { HostedGoalController } from "./goal-controller.js";
import { goalQueueInput } from "./goal-input-ledger.js";
import type { HostedGoalCapability } from "./goal-capability.js";
import type { ToolPermissionCheck } from "./permission-gate.js";
import { scheduleLiveSessionTitleSummary } from "./session-title-live.js";
import { completePiPrompt } from "./session-factory.js";
import type { PiCapabilityPorts } from "./host-capabilities.js";
import { NativePluginCapabilityHost } from "./native-plugin-capabilities.js";
import { reloadHostedSessionResources } from "./session-resource-reload.js";
import {
  applyWorkspaceMemoryPatch,
  parseWorkspaceMemoryPatch,
  readWorkspaceMemoryIndex,
  shouldRunWorkspaceMemoryExtraction,
} from "./workspace-memory.js";
import { reconcileWorkspaceMemoryIndex } from "@picode/shared/node";
import {
  buildWorkspaceMemoryExtractionPrompt,
  buildWorkspaceMemoryTranscript,
  containsDirectWorkspaceMemoryWrite,
  containsEligibleWorkspaceMemoryUserProse,
  currentWorkspaceMemoryTurnRows,
  readWorkspaceMemoryManifest,
  selectWorkspaceMemoryExtractionRows,
} from "./workspace-memory-extraction.js";
import {
  countRealUserMessages,
  createSessionFirstGate,
  shouldAutoSummarizeTitle,
  type ForkTitlePlaceholder,
  type TitleSummarySettings,
} from "./session-title-summary.js";
import { runSessionResume } from "./session-tree.js";
import {
  contextUsagePublish,
  type CreatePiSession,
  type PiExtensionUiResponse,
  type PiHostEvent,
  type PiSessionPort,
  type PiSessionTreeNode,
  type PiSkillView,
  type PiSlashCommandView,
  type SessionResumeRequest,
  type SessionResumeResult,
} from "./types.js";

export interface HostedSession {
  readonly goal: HostedGoalCapability;
  readonly sessionId: string;
  readonly identity: string;
  readonly workspacePath: string;
  /** Agent 实际 cwd。worktree 会话不是 workspacePath。 */
  readonly cwd: string;
  readonly sessionFile: string;
  readSubagentDirectory(): Promise<{
    view: SubagentHistoryView;
    projection: SubagentProjectionState | undefined;
  }>;
  readonly parentSessionId?: string;
  readonly workId?: string;
  /** 已授权的声明式工具策略，与 MCP 连接无关。 */
  capabilities?: NativePluginCapabilityHost;
  /** 会话级 MCP tap：宿主复用 Pi 已建立的连接（MCP Apps bridge 也用它）。 */
  readonly mcpTaps?: import("./mcp-connection-tap.js").McpTapRegistry;
  /** 本会话是否允许使用工作区记忆；远端和侧聊为 false。不随项目开关变化。 */
  readonly memoryCapable: boolean;
  /** 创建时的开关快照，只用于遥测与日志；实时判定走 `readMemoryEnabled()`。 */
  readonly memoryEnabledAtCreation: boolean;
  /**
   * 项目记忆开关的当前值，每次调用重读 `.pi/picode.json`。
   * 不缓存：缓存快照会让“在已有会话里打开开关”对抽取与权限不生效。
   */
  readMemoryEnabled(): Promise<boolean>;
  readonly projector: PiToV4Projector;
  readonly queue: HostQueue;
  readonly ui: ExtensionUiHost;
  readonly bridge: CommandBridge;
  readonly viaRegistry: boolean;
  listModels(): Array<{ providerId: string; modelId: string }>;
  listSkills(): PiSkillView[];
  listSlashCommands(): PiSlashCommandView[];
  reloadResources(): Promise<void>;
  readonly isIdle: boolean;
  /** 常驻池唯一读的忙闲事实。投影 phase 不是 running 时也要算上 Pi 自己还在跑。 */
  readonly hasResidencyBlockingWork: boolean;
  waitTurn(): Promise<void>;
  abort(): Promise<void>;
  continueAfterError(): Promise<void>;
  cancelManagedProcess(workId: string): Promise<"killed" | "missing" | "unrelated">;
  setRunningSubagentModel(input: {
    childSessionId: string;
    provider: string;
    model: string;
    thought: string;
  }): Promise<boolean>;
  compact(): Promise<void>;
  navigateTree(
    targetId: string,
    options?: { summarize?: boolean; customInstructions?: string },
  ): Promise<{ cancelled?: boolean } | void>;
  resumeAt(request: SessionResumeRequest): Promise<SessionResumeResult>;
  captureAbandonedBranch(
    request: SessionResumeRequest,
  ): { entries: readonly unknown[] } | undefined;
  /** 叶子已经裁好。摘要写在这个会话上，取消只撤掉「正在总结」。 */
  summarizeAbandoned(
    captured: { entries: readonly unknown[] },
    request: SessionResumeRequest,
  ): Promise<void>;
  noteBranchSummary(active: boolean): void;
  readSessionTree(): PiSessionTreeNode[];
  labelSessionEntry(entryId: string, label?: string): PiSessionTreeNode[];
  deleteSessionBranch(entryId: string): PiSessionTreeNode[];
  branchFrom?(entryId: string): { sessionId: string; sessionFile: string };
  reloadHistory(content: string): void;
  hydrateHistory(content: string): HistoryHydrationTiming;
  setModel(provider: string, modelId: string, thought?: string): Promise<void>;
  /**
   * 当前模型选型（Pi session 事实 + 投影 thought）。
   * 投影 config 只是派生展示，不能当作“当前模型”的判据。
   */
  getCurrentModelSelection():
    | ({ providerId: string; modelId: string } & {
        options?: { reasoningLevel: string };
      })
    | undefined;
  setThinkingLevel(level: string): void;
  setSessionName(name: string): void;
  /** 把手改标题写进投影并通知侧栏。只改 session 文件的话，当前列表仍显示旧标题。 */
  publishCustomTitle(title: string): void;
  /** 用户手动 fork 出来的分支：占位标题等下一轮真实用户消息后由自动总结替换一次。 */
  markForkTitlePlaceholder(placeholder: string, userCountBeforeFork: number): void;
  /** 仍是 fork 占位标题时返回它。手改或已换成总结标题后是 undefined。 */
  readonly forkTitlePlaceholder: () => ForkTitlePlaceholder | undefined;
  setFeedback(entityId: string, feedback: "like" | "dislike" | null): void;
  markTurnFilesReverted(turnId: string): void;
  requestConfirm(toolName: string, reason: string, args?: unknown): Promise<boolean>;
  /** 本会话里点过「允许本会话」的工具。 */
  readonly sessionAllows: Set<string>;
  /** 从此处继续：新会话沿用原会话的模式和已允许工具。 */
  applyAccessFrom(source: HostedSession): void;
  /** 立刻改这个会话的权限。完全访问会放掉正在等的工具授权。 */
  setCollaborationMode(mode: string): void;
  /** UI 设计模式。只改宿主状态，不往会话里写消息。 */
  setUiDesignMode(enabled: boolean): void;
  isUiDesignMode(): boolean;
  /** 宿主裁决的活跃插件会话模式（唯一事实源）。 */
  getPluginSessionMode(): { pluginId: string; modeId: string } | null;
  isPluginSessionModeExclusive?(): boolean;
  setPluginSessionMode(mode: { pluginId: string; modeId: string } | null): Promise<void>;
  publishUi(): void;
  /**
   * 关掉扩展命令的回执弹窗。快照是这条回执的所有者，界面不自己记「已关」，
   * 否则切走再切回来会从快照里重新弹一遍。返回 false = 已经没有这条（重复关闭）。
   */
  dismissExtensionNotice(noticeId: string): boolean;
  dispose(): void | Promise<void>;
  onDeltas(listener: (deltas: ConversationDelta[]) => void): () => void;
  /** 只报告当前活会话新提交的历史变化，无回放、无载荷。 */
  onHistoryCommit(listener: () => void): () => void;
  onNotify(
    listener: (message: string, notifyType: "info" | "warning" | "error") => void,
  ): () => void;
}

export type PiStoredSummary = {
  sessionId: string;
  sessionFile: string;
  title: string;
  createdAt: number;
  lastActivityAt: number;
  lastAssistantPreview?: string;
  cwd?: string;
  /** 用户分叉来源（jsonl header 的 parentSession 解成会话 id）。 */
  parentSessionId?: string;
};

let abortInflightNetwork = (): void => undefined;

/** bootstrap 把代理 fetch 的取消接进来。Pi abort 信号到不了 socket 时，Stop 仍能拆掉请求。 */
export function setInflightNetworkAbort(abort: () => void): void {
  abortInflightNetwork = abort;
}

export type PiStoredSession = {
  sessionId: string;
  sessionFile: string;
  identity: string;
  workspacePath: string;
  /** 磁盘上的分叉来源；冷打开时用它恢复 parentSessionId。 */
  parentSessionId?: string;
  /** 限定冷读（`readScopedSessionHistory`）时带上原文；普通查找不挂整份转录。 */
  content?: string;
};

/** 工作区限定冷读的结果。`missing` 表示该工作区没有这个会话，IO 失败则抛出。 */
export type PiScopedSessionHistoryRead =
  | {
      status: "found";
      sessionId: string;
      sessionFile: string;
      /** 限定查找的工作区 key（不是 header cwd）。 */
      identity: string;
      /** header 的会话 cwd；worktree 会话与 identity 不同。 */
      workspacePath: string;
      /** header 的创建时间；没有 header 时为 null。 */
      createdAt: number | null;
      content: string;
    }
  | { status: "missing" };

/** 冷打开一次的三段耗时。已在注册表里的会话不产生这条。 */
export interface ConversationOpenTiming {
  sessionId: string;
  /** find + 读文件 + 解析。不含重放，不含 Pi 自己读文件。 */
  readJsonlMs: number;
  /** createSession，含 Pi createAgentSession。 */
  createPiSessionMs: number;
  /** projector.replay，不含解析。 */
  replayMs: number;
  bytes: number;
  eventCount: number;
}

export interface HistoryHydrationTiming {
  parseMs: number;
  replayMs: number;
  eventCount: number;
}

export interface RegistryOptions {
  storageRoot: string;
  createSession: CreatePiSession;
  resolveDeclarativeCommand?: (cwd: string, text: string) => Promise<string | undefined>;
  /** 冷打开完成后调用一次。缺省不打日志。 */
  onConversationOpenTiming?: (timing: ConversationOpenTiming) => void;
  profile?: DeliveryProfileName;
  loadExtensions?: boolean;
  createToolPermission?: (hosted: HostedSession) => ToolPermissionCheck;
  /** 原生插件能力绑定来源（宿主按安装记录 + 授权推导）。 */
  capabilities?: PiCapabilityPorts;
  /** 统一原生插件 GUI 中枢，用于会话模式同步与审查挂起桥接。 */
  pluginGuiHub?: PluginGuiHub;
  /** Pi 原生会话根目录，缺省 `~/.pi/agent/sessions`。测试可注入。 */
  nativeSessionsRoot?: string;
  /**
   * 协议宿主把 Plannotator 的审查页交给内置浏览器。
   * 纯 CLI 不打开，插件继续用本机浏览器。
   */
  redirectPlannotatorToEmbeddedBrowser?: boolean;
  /** 自动标题总结的模型调用。测试注入，缺省走 Pi 模型目录。 */
  completeTitlePrompt?: (request: {
    providerId: string;
    modelId: string;
    system: string;
    prompt: string;
  }) => Promise<string | null>;
  /** 工作区记忆抽取的模型调用。测试注入，缺省走 Pi 模型目录。 */
  completeMemoryPrompt?: (request: {
    providerId: string;
    modelId: string;
    system: string;
    prompt: string;
    signal?: AbortSignal;
  }) => Promise<string | null>;
  /** 自动标题开关。测试注入，缺省读 `~/.pi/agent/zcode-title-summary.json`。 */
  readTitleSummarySettings?: () => Promise<TitleSummarySettings>;
}

const execFileAsync = promisify(execFile);

/** 只接受本仓库已注册的 worktree。其它路径回落到 workspace，避免会话 cwd 被指到仓库外。 */
export async function acceptedWorkingDirectory(
  workspacePath: string,
  workingDirectory?: string,
): Promise<string> {
  const home = resolve(workspacePath);
  if (!workingDirectory) return home;
  const wanted = resolve(workingDirectory);
  if (wanted === home) return home;
  try {
    const { stdout } = await execFileAsync("git", ["worktree", "list", "--porcelain"], {
      cwd: home,
      timeout: 5000,
      windowsHide: true,
    });
    const listed = stdout
      .split(/\r?\n/u)
      .filter((line) => line.startsWith("worktree "))
      .map((line) => resolve(line.slice("worktree ".length).trim()));
    if (listed.includes(wanted)) return wanted;
  } catch {
    // git 不可用或不是仓库：不接受覆盖。
  }
  return home;
}

function encodeKey(identity: string): string {
  return Buffer.from(identity).toString("base64url");
}

function nativeSessionsRoot(override?: string): string {
  return override ?? join(homedir(), ".pi", "agent", "sessions");
}

function nativeSessionDir(cwd: string, root: string): string {
  // remote identity 以 remote: 开头。path.resolve 会把它变成当前盘下的相对路径，
  // 和真正的远端 cwd（又会被解析成 C:\root\...）不是同一个目录，侧栏就找不到会话。
  const encoded = cwd.startsWith("remote:") ? cwd : resolve(cwd);
  const safePath = `--${encoded.replace(/^[\\/]/u, "").replace(/[\\/:]/gu, "-")}--`;
  return join(root, safePath);
}

function fileStem(file: string): string {
  return file.replace(/\.jsonl$/u, "");
}

/** 本地路径比较口径与 `pi-subagent-index` 一致：`resolve` 后 Windows 忽略大小写。 */
function sameLocalPath(left: string, right: string): boolean {
  const leftPath = resolve(left);
  const rightPath = resolve(right);
  return process.platform === "win32"
    ? leftPath.toLowerCase() === rightPath.toLowerCase()
    : leftPath === rightPath;
}

/**
 * 把 jsonl header 的 `parentSession` 还原成会话 id。
 *
 * Pi 写的是父会话文件路径（`<timestamp>_<sessionId>.jsonl`）；时间戳不含下划线，
 * 所以取文件名里第一个下划线之后即可。已经直接是 id 时原样返回。
 */
function sessionIdFromParentReference(reference: string | undefined): string | undefined {
  const value = reference?.trim();
  if (!value) return undefined;
  if (!/[\\/]/u.test(value)) return value;
  const stem = fileStem(value.split(/[\\/]/u).pop() ?? "");
  const separator = stem.indexOf("_");
  const id = (separator >= 0 ? stem.slice(separator + 1) : stem).trim();
  return id || undefined;
}

async function collectPicodeSubagentSessionIds(dir: string, ids: Set<string>): Promise<void> {
  let entries: string[] = [];
  try {
    entries = await readdir(dir);
  } catch {
    return;
  }
  await Promise.all(
    entries.map(async (entry) => {
      let files: string[] = [];
      try {
        files = await readdir(join(dir, entry, "picode-subagent"));
      } catch {
        return;
      }
      for (const file of files) {
        if (!file.endsWith(".jsonl")) continue;
        const sessionId = sessionIdFromPiJsonlName(file);
        if (sessionId) ids.add(sessionId);
      }
    }),
  );
}

function piSessionFileName(sessionId: string, at = new Date()): string {
  return `${at.toISOString().replace(/[:.]/g, "-")}_${sessionId}.jsonl`;
}

function permissionAllowed(response: PiExtensionUiResponse): boolean {
  if ("cancelled" in response) return false;
  if ("confirmed" in response) return response.confirmed;
  if (!("value" in response)) return false;
  return response.value !== "deny" && response.value !== "no" && response.value !== "";
}

function elapsedMs(startedAt: number): number {
  return Math.max(0, Math.round(performance.now() - startedAt));
}

function branchedSessionTitle(parentTitle: string): string {
  const title = parentTitle.trim();
  return title ? `分支-${title}` : "分支";
}

function assertBranchSummaryIdle(projector: PiToV4Projector): void {
  if (!projector.isBranchSummaryRunning()) return;
  // 总结被丢下的分支时，这个会话不能再分叉或再开一条分支。停止不走这里。
  throw Object.assign(new Error("Wait for the branch summary to finish"), {
    reasonCode: "guard.sessionTreeBusy",
  });
}

/**
 * 正文摘要只解析前 1 MiB，截断时沿用 mtime 修正活动时间；名称单独扫描完整元数据，
 * 避免文件头上限使已经总结的标题回退。打开会话仍按原路径完整重放。
 */
const MAX_SUMMARY_READ_BYTES = 1024 * 1024;
const SUMMARY_READ_CONCURRENCY = 4;
/**
 * 连续续抽上限。截断或抽取期间又来了新 turn 时，本次结束后立即续抽，不等频率闸门；
 * 每轮游标必然前进，链条会自然收敛，这个上限只防病态输入把循环拉得过长。
 */
const WORKSPACE_MEMORY_EXTRACTION_CHAIN_LIMIT = 3;

interface SessionFileHead {
  content: string;
  /** 文件比读取上限大：`lastActivityAt` 需要外部修正。 */
  truncated: boolean;
  mtimeMs: number;
}

/**
 * 读取文件前 maxBytes 字节。
 *
 * 读不出来（不存在/无权限）返回 null，与原实现的 `catch(() => "")` 等价。
 * 用循环读而不是单次 `handle.read`：POSIX 允许短读，单次调用会静默少读一截。
 */
async function readFileHead(path: string, maxBytes: number): Promise<SessionFileHead | null> {
  const handle = await open(path, "r").catch(() => undefined);
  if (!handle) return null;
  try {
    const info = await handle.stat().catch(() => undefined);
    if (!info || info.size === 0) return null;
    const length = Math.min(info.size, maxBytes);
    const buffer = Buffer.alloc(length);
    let filled = 0;
    while (filled < length) {
      const { bytesRead } = await handle.read(buffer, filled, length - filled, filled);
      if (bytesRead === 0) break;
      filled += bytesRead;
    }
    return {
      content: buffer.toString("utf8", 0, filled),
      truncated: info.size > maxBytes,
      mtimeMs: info.mtimeMs,
    };
  } catch {
    return null;
  } finally {
    await handle.close().catch(() => undefined);
  }
}

export class HostSessionRegistry {
  private readonly sessions = new Map<string, HostedSession>();
  private readonly nativePluginScopeReleases = new WeakMap<HostedSession, () => void>();
  private readonly pluginModeRevokers = new WeakMap<HostedSession, (pluginId: string) => void>();
  private readonly children = new Map<string, Set<string>>();
  private readonly toolChecks = new Map<string, ToolPermissionCheck>();
  private readonly nativeToolInvocations = new Map<AbortController, NativePluginToolBinding>();

  constructor(private readonly options: RegistryOptions) {
    if (options.redirectPlannotatorToEmbeddedBrowser) {
      installPlannotatorEmbeddedBrowserRedirect();
    }
    // UI 设计模式要靠插件注册的 `plannotator` 工具，而它在 Pi 宿主上默认不注册。
    // 插件每个会话读一次这个环境变量，所以要在建会话之前替用户打开。
    ensurePlannotatorAgentToolEnabled();
  }

  get(sessionId: string): HostedSession | undefined {
    return this.sessions.get(sessionId);
  }

  async create(input: {
    workspaceIdentity?: string | null;
    workspacePath: string;
    workingDirectory?: string;
    sessionId?: string;
    parentSessionId?: string;
    viaRegistry?: boolean;
    omitHostExtensions?: boolean;
    /** 本会话是否允许使用记忆（本地工作区、非侧聊）。 */
    memoryEnabled?: boolean;
    /** 创建时的项目开关值，只作初始值；之后每轮重读。 */
    memoryEnabledAtCreation?: boolean;
    /**
     * 调用方在这次 create 之前已经花在 find 上的时间。
     * 冷恢复把找到的文件从 storedSession 传进来，这里不再扫第二遍。
     */
    openReadMs?: number;
    /** 已经定位到的 jsonl。传入后不再 find。 */
    storedSession?: PiStoredSession;
  }): Promise<HostedSession> {
    let priorReadMs = input.openReadMs ?? 0;
    if (input.sessionId) {
      const existing = this.sessions.get(input.sessionId);
      if (existing) return existing;
    }
    if (input.storedSession) {
      const stored = input.storedSession;
      return this.openFile({
        sessionId: stored.sessionId,
        identity: stored.identity,
        workspacePath: input.workspacePath,
        cwd: stored.workspacePath,
        sessionFile: stored.sessionFile,
        parentSessionId: input.parentSessionId ?? stored.parentSessionId,
        viaRegistry: input.viaRegistry,
        omitHostExtensions: input.omitHostExtensions,
        memoryEnabled: input.memoryEnabled,
        memoryEnabledAtCreation: input.memoryEnabledAtCreation,
        priorReadMs,
      });
    }
    if (input.sessionId) {
      const findStarted = performance.now();
      const stored = await this.find(input.sessionId);
      priorReadMs += elapsedMs(findStarted);
      if (stored) {
        return this.openFile({
          sessionId: stored.sessionId,
          identity: stored.identity,
          workspacePath: input.workspacePath,
          cwd: stored.workspacePath,
          sessionFile: stored.sessionFile,
          parentSessionId: input.parentSessionId ?? stored.parentSessionId,
          viaRegistry: input.viaRegistry,
          omitHostExtensions: input.omitHostExtensions,
          memoryEnabled: input.memoryEnabled,
          memoryEnabledAtCreation: input.memoryEnabledAtCreation,
          priorReadMs,
        });
      }
    }
    const identity = workspaceKey(input.workspaceIdentity, input.workspacePath);
    const sessionId = input.sessionId ?? randomUUID();
    const dir = nativeSessionDir(identity, nativeSessionsRoot(this.options.nativeSessionsRoot));
    await mkdir(dir, { recursive: true });
    const cwd = await acceptedWorkingDirectory(input.workspacePath, input.workingDirectory);
    return this.openFile({
      sessionId,
      identity,
      workspacePath: input.workspacePath,
      cwd,
      sessionFile: join(dir, piSessionFileName(sessionId)),
      parentSessionId: input.parentSessionId,
      viaRegistry: input.viaRegistry,
      omitHostExtensions: input.omitHostExtensions,
      memoryEnabled: input.memoryEnabled,
      memoryEnabledAtCreation: input.memoryEnabledAtCreation,
      priorReadMs,
    });
  }

  async spawn(parentId: string): Promise<HostedSession> {
    const parent = this.sessions.get(parentId);
    if (!parent) throw new Error(`pi-host parent not found: ${parentId}`);
    return this.create({
      workspaceIdentity: parent.identity,
      workspacePath: parent.workspacePath,
      parentSessionId: parentId,
      viaRegistry: true,
      omitHostExtensions: true,
    });
  }

  async fork(parentId: string, entryId: string): Promise<HostedSession> {
    const parent = this.sessions.get(parentId);
    if (!parent) throw new Error(`pi-host parent not found: ${parentId}`);
    assertBranchSummaryIdle(parent.projector);
    const title = branchedSessionTitle(parent.projector.getSnapshot().meta.title);
    if (parent.branchFrom) {
      const branched = parent.branchFrom(entryId);
      const child = await this.openFile({
        sessionId: branched.sessionId,
        identity: parent.identity,
        workspacePath: parent.workspacePath,
        sessionFile: branched.sessionFile,
        parentSessionId: parentId,
        viaRegistry: true,
        memoryEnabled: parent.memoryCapable,
        memoryEnabledAtCreation: parent.memoryEnabledAtCreation,
      });
      // 分叉文件的 jsonl 只留到分叉点。此刻数出的真实用户消息就是分叉前的历史。
      child.markForkTitlePlaceholder(
        title,
        countRealUserMessages(child.projector.getSnapshot().rows.window),
      );
      child.publishCustomTitle(title);
      return child;
    }
    const sessionId = randomUUID();
    const dir = nativeSessionDir(
      parent.identity,
      nativeSessionsRoot(this.options.nativeSessionsRoot),
    );
    await mkdir(dir, { recursive: true });
    const sessionFile = join(dir, piSessionFileName(sessionId));
    await copyFile(parent.sessionFile, sessionFile).catch(() => undefined);
    const hosted = await this.openFile({
      sessionId,
      identity: parent.identity,
      workspacePath: parent.workspacePath,
      sessionFile,
      viaRegistry: true,
      memoryEnabled: parent.memoryCapable,
      memoryEnabledAtCreation: parent.memoryEnabledAtCreation,
    });
    await hosted.navigateTree(entryId);
    // 裁到分叉点之后才开始数，否则会把父会话后面的消息算进来。
    hosted.markForkTitlePlaceholder(
      title,
      countRealUserMessages(hosted.projector.getSnapshot().rows.window),
    );
    hosted.publishCustomTitle(title);
    return hosted;
  }

  /** 从此处继续：复制到当前叶子，再只在新会话上导航。原会话叶子不动。 */
  async resumeIntoNewSession(
    parentId: string,
    request: SessionResumeRequest,
  ): Promise<
    | { cancelled: true }
    | {
        cancelled: false;
        sessionId: string;
        hosted: HostedSession;
        editorText?: string;
        tree: SessionResumeResult["tree"];
      }
  > {
    const parent = this.sessions.get(parentId);
    if (!parent) throw new Error(`pi-host parent not found: ${parentId}`);
    assertBranchSummaryIdle(parent.projector);
    const leaf = parent.readSessionTree().find((node) => node.leaf);
    if (!leaf) {
      throw Object.assign(new Error("Entry not found"), {
        reasonCode: "guard.sessionTreeEntryMissing",
      });
    }
    const child = await this.fork(parentId, leaf.id);
    child.applyAccessFrom(parent);
    // 先记下丢掉的路径，再裁切。裁完叶子已经停在目标上，再收集就空了。
    const captured = request.summarize ? child.captureAbandonedBranch(request) : undefined;
    const previousAbort = parent.abort;
    const restoreAbort = () => {
      parent.abort = previousAbort;
    };
    parent.abort = () => child.abort();
    try {
      const result = await child.resumeAt({ ...request, summarize: false });
      if (result.cancelled) {
        restoreAbort();
        await this.delete(child.sessionId);
        return { cancelled: true };
      }
      // resumeAt 把行集重建到用户点选的节点。分叉基线要按裁完后的历史重算，
      // 否则会按当前叶子的条数跳过，总结种子永远为空。
      const placeholder = child.forkTitlePlaceholder();
      if (placeholder) {
        child.markForkTitlePlaceholder(
          placeholder.placeholder,
          countRealUserMessages(child.projector.getSnapshot().rows.window),
        );
      }
      if (captured) {
        // 回执先返回，界面才能先进入新会话。摘要接着写在新会话里。
        void child.summarizeAbandoned(captured, request).finally(restoreAbort);
      } else {
        restoreAbort();
      }
      return {
        cancelled: false,
        sessionId: child.sessionId,
        hosted: child,
        ...(result.editorText ? { editorText: result.editorText } : {}),
        tree: result.tree,
      };
    } catch (error) {
      restoreAbort();
      await this.delete(child.sessionId).catch(() => undefined);
      throw error;
    }
  }

  async abort(workId: string): Promise<boolean> {
    const child = this.sessions.get(workId);
    if (!child?.parentSessionId) return false;
    await child.abort();
    return true;
  }

  revokePluginCapabilities(pluginId: string, storageRoot: string, epoch: number): void {
    for (const [invocation, binding] of this.nativeToolInvocations) {
      if (
        binding.pluginId === pluginId &&
        binding.storageRoot === storageRoot &&
        binding.epoch < epoch
      ) {
        invocation.abort(nativePluginRevoked());
      }
    }
    for (const hosted of this.sessions.values()) {
      const host = hosted.capabilities;
      const pluginBindings = host?.bindings.filter((binding) => binding.pluginId === pluginId) ?? [];
      const matched = pluginBindings.some(
        (binding) => binding.storageRoot === storageRoot && binding.epoch < epoch,
      );
      if (matched) {
        host?.revoke(pluginId);
        this.pluginModeRevokers.get(hosted)?.(pluginId);
      } else if (pluginBindings.length === 0 && hosted.getPluginSessionMode()?.pluginId === pluginId) {
        // 无 toolPolicy 绑定的纯模式插件在所属存储根撤销时也应清理活跃模式。
        const expectedRoot = join(this.options.storageRoot, "cli", "plugins");
        if (
          sameLocalPath(storageRoot, expectedRoot) ||
          sameLocalPath(storageRoot, this.options.storageRoot)
        ) {
          this.pluginModeRevokers.get(hosted)?.(pluginId);
        }
      }
    }
  }

  /** 插件被停用或卸载时立即清理所有活会话中归属于该插件的模式与挂起。 */
  revokePluginMode(pluginId: string): void {
    for (const hosted of this.sessions.values()) {
      hosted.capabilities?.revoke(pluginId);
      this.pluginModeRevokers.get(hosted)?.(pluginId);
    }
  }

  async delete(sessionId: string, identity?: string): Promise<boolean> {
    const files = new Set<string>();
    const hosted = this.sessions.get(sessionId);
    if (hosted) {
      files.add(hosted.sessionFile);
      await hosted.abort().catch(() => undefined);
      await hosted.dispose();
      this.sessions.delete(sessionId);
      this.toolChecks.delete(sessionId);
      this.children.delete(sessionId);
      for (const ids of this.children.values()) ids.delete(sessionId);
    }
    if (identity) {
      const sessionsRoot = nativeSessionsRoot(this.options.nativeSessionsRoot);
      const dirs: Array<{ dir: string; idFrom: "file" | "header" }> = [
        {
          dir: join(this.options.storageRoot, "pi-host-sessions", encodeKey(identity)),
          idFrom: "file",
        },
        { dir: nativeSessionDir(identity, sessionsRoot), idFrom: "header" },
      ];
      const legacyRemotePath = identity.startsWith("remote:")
        ? identity.slice(identity.indexOf(":/") + 1)
        : "";
      if (legacyRemotePath.startsWith("/") && legacyRemotePath !== "/") {
        dirs.push({ dir: nativeSessionDir(legacyRemotePath, sessionsRoot), idFrom: "header" });
      }
      for (const { dir, idFrom } of dirs) {
        for (const item of await this.listDir(dir, idFrom)) {
          if (item.sessionId === sessionId) files.add(item.sessionFile);
        }
      }
    } else if (!hosted) {
      const stored = await this.find(sessionId);
      if (stored) files.add(stored.sessionFile);
    }
    if (files.size === 0) return false;
    await Promise.all(
      [...files].map(async (file) => {
        // 会话文件可能还被刚关掉的句柄占着。Windows 上立刻删会失败，会话就留在列表里。
        for (let attempt = 0; attempt < 4; attempt += 1) {
          try {
            await rm(file, { force: true });
            return;
          } catch {
            await new Promise((resolve) => setTimeout(resolve, 40 * (attempt + 1)));
          }
        }
        await rm(file, { force: true });
      }),
    );
    return true;
  }

  async list(identity: string): Promise<PiStoredSummary[]> {
    const hosted = await this.listDir(
      join(this.options.storageRoot, "pi-host-sessions", encodeKey(identity)),
      "file",
    );
    const sessionsRoot = nativeSessionsRoot(this.options.nativeSessionsRoot);
    const native = await this.listDir(nativeSessionDir(identity, sessionsRoot), "header");
    // 旧文件写在 path.resolve(远端路径) 下，Windows 上是 C:\root\...。新文件按 identity 存。
    const legacyRemotePath = identity.startsWith("remote:")
      ? identity.slice(identity.indexOf(":/") + 1)
      : "";
    const legacy =
      legacyRemotePath.startsWith("/") && legacyRemotePath !== "/"
        ? await this.listDir(nativeSessionDir(legacyRemotePath, sessionsRoot), "header")
        : [];
    const byId = new Map<string, PiStoredSummary>();
    for (const item of [...hosted, ...native, ...legacy]) byId.set(item.sessionId, item);
    return [...byId.values()];
  }

  /**
   * 父会话目录下 `picode-subagent` 里的 jsonl。左侧列表不扫这里；
   * 按 id 认身份时用这份集合把漏进任务索引的行标成子会话。
   */
  async listPicodeSubagentSessionIds(identity: string): Promise<Set<string>> {
    const ids = new Set<string>();
    const sessionsRoot = nativeSessionsRoot(this.options.nativeSessionsRoot);
    const dirs = [
      join(this.options.storageRoot, "pi-host-sessions", encodeKey(identity)),
      nativeSessionDir(identity, sessionsRoot),
    ];
    const legacyRemotePath = identity.startsWith("remote:")
      ? identity.slice(identity.indexOf(":/") + 1)
      : "";
    if (legacyRemotePath.startsWith("/") && legacyRemotePath !== "/") {
      dirs.push(nativeSessionDir(legacyRemotePath, sessionsRoot));
    }
    await Promise.all(dirs.map((dir) => collectPicodeSubagentSessionIds(dir, ids)));
    return ids;
  }

  async readSubagentDirectory(sessionId: string, identity?: string) {
    const hosted = this.get(sessionId);
    if (hosted) {
      if (identity && hosted.identity !== identity) return undefined;
      return hosted.readSubagentDirectory();
    }
    const stored = identity
      ? await this.findScopedSubagentParent(sessionId, identity)
      : await this.find(sessionId);
    if (!stored) return undefined;
    const children = await listPiSubagentChildren({
      parentSessionFile: stored.sessionFile,
      parentSessionId: sessionId,
    });
    return {
      view: subagentHistoryView(children.filter((child) => !hasLiveSubagent(child.childSessionId))),
      projection: undefined,
    };
  }

  /**
   * 原生插件冷历史的工作区限定读取。
   *
   * 只走 `findScopedSubagentParent` 的两个限定目录，不回落全库 `find`，不建会话记录、
   * 不启动 runtime。legacy 目录名是身份的 base64url 编码，目录命中即归属；原生目录名是
   * 路径折叠（`/`、`\`、`:` 都换成 `-`），必须再用 header `cwd` 核对归属，否则撞名的另一个
   * 工作区能读到不属于它的转录。远端身份不读本地 JSONL。
   */
  async readScopedSessionHistory(input: {
    sessionId: string;
    identity: string;
  }): Promise<PiScopedSessionHistoryRead> {
    const identity = input.identity.trim();
    // 空身份不能当工作区；远端（含旧版远端目录名）没有可以交付的本地转录。
    if (!identity || isRemoteWorkspaceIdentity(identity)) return { status: "missing" };
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,199}$/u.test(input.sessionId)) return { status: "missing" };
    const located = await this.findScopedSubagentParent(input.sessionId, identity, {
      strict: true,
    });
    const content = located?.content;
    if (!located || content === undefined) return { status: "missing" };
    const header = readSessionHeader(content);
    const cwd = header?.cwd?.trim();
    // 列在旧远端路径下的转录同样不交付。
    if (cwd && isRemoteWorkspaceIdentity(cwd)) return { status: "missing" };
    const hostedDir = join(this.options.storageRoot, "pi-host-sessions", encodeKey(identity));
    if (!sameLocalPath(dirname(located.sessionFile), hostedDir)) {
      // 原生目录名不可逆：只有 header cwd 与限定身份指向同一个本地路径才有归属证明。
      if (!cwd || !sameLocalPath(cwd, identity)) return { status: "missing" };
    }
    return {
      status: "found",
      sessionId: input.sessionId,
      sessionFile: located.sessionFile,
      // 身份仍取限定查找的 key；header cwd 单独返回，worktree 会话不得改挂到另一个身份。
      identity,
      workspacePath: cwd ?? identity,
      createdAt: header?.timestamp ?? null,
      content,
    };
  }

  private async findScopedSubagentParent(
    sessionId: string,
    identity: string,
    options: { strict?: boolean } = {},
  ) {
    const key = encodeKey(identity);
    const hosted = await this.readStored(
      join(this.options.storageRoot, "pi-host-sessions", key, `${sessionId}.jsonl`),
      sessionId,
      key,
      true,
      options.strict,
    );
    if (hosted) return hosted;
    const folder = nativeSessionDir(identity, nativeSessionsRoot(this.options.nativeSessionsRoot));
    return await this.findJsonlInDir(folder, sessionId, basename(folder), false, options.strict);
  }

  async find(sessionId: string): Promise<PiStoredSession | null> {
    const hostedRoot = join(this.options.storageRoot, "pi-host-sessions");
    const hosted = await this.findInRoot(hostedRoot, sessionId, {
      decodeDir: true,
      match: "file",
    });
    if (hosted) return hosted;
    return this.findInRoot(nativeSessionsRoot(this.options.nativeSessionsRoot), sessionId, {
      decodeDir: false,
      match: "header",
    });
  }

  private async openFile(input: {
    sessionId: string;
    identity: string;
    workspacePath: string;
    cwd?: string;
    sessionFile: string;
    parentSessionId?: string;
    viaRegistry?: boolean;
    omitHostExtensions?: boolean;
    memoryEnabled?: boolean;
    memoryEnabledAtCreation?: boolean;
    priorReadMs?: number;
  }): Promise<HostedSession> {
    const live = this.sessions.get(input.sessionId);
    if (live) return live;
    const createStarted = performance.now();
    const subagentOwner: LiveSubagentOwner = {
      sessionId: input.sessionId,
      identity: input.identity,
    };
    const verifyNativeTool = this.options.capabilities?.verifyNativePluginTool;
    const verifyNativeInstall = this.options.capabilities?.verifyNativePluginToolInstall;
    const nativeTools = { lifetime: new AbortController() };
    const initialPolicies = await this.loadToolPolicies(
      input.workspacePath,
      input.cwd ?? input.workspacePath,
    );
    let owner: HostedSession | undefined;
    const pi = await this.options.createSession({
      sessionId: input.sessionId,
      workspacePath: input.workspacePath,
      workspaceIdentity: input.identity,
      ...(verifyNativeTool &&
      verifyNativeInstall &&
      !input.omitHostExtensions &&
      !isRemoteWorkspaceIdentity(input.identity)
        ? {
            runNativePluginTool: async (binding, args, toolCallId, signal) => {
              const hosted = owner;
              const isCurrent = () => this.get(input.sessionId) === hosted;
              if (!hosted || !isCurrent()) {
                throw new Error("Native plugin session is unavailable");
              }
              const invocation = new AbortController();
              const signals = [invocation.signal, nativeTools.lifetime.signal];
              if (signal) signals.push(signal);
              const invocationSignal = AbortSignal.any(signals);
              const statusKeys = new Set<string>();
              // 模型回传的 toolCallId 可能重复，状态清理必须只影响宿主的这一次调用。
              const statusPrefix = `plugin:${binding.pluginId}:${randomUUID()}:`;
              const setStatus = (statusKey: string, statusText?: string) =>
                hosted.ui.handle({
                  id: toolCallId,
                  type: "extension_ui_request",
                  method: "setStatus",
                  statusKey,
                  statusText,
                });
              const clearStatuses = () => {
                if (statusKeys.size === 0) return;
                for (const key of statusKeys) setStatus(key);
                statusKeys.clear();
                hosted.publishUi();
              };
              // 撤销回执先于异步工具收尾；必须同步移除旧调用的状态，避免迟到清理影响新调用。
              invocationSignal.addEventListener("abort", clearStatuses, { once: true });
              this.nativeToolInvocations.set(invocation, binding);
              try {
                const result = await runHostNativePluginTool({
                  binding,
                  args,
                  toolCallId,
                  ui: hosted.ui,
                  publish: hosted.publishUi,
                  verify: verifyNativeTool,
                  verifyInstall: verifyNativeInstall,
                  signal: invocationSignal,
                  status: (key: string, text: string) => {
                    if (
                      invocationSignal.aborted ||
                      !isCurrent() ||
                      !this.nativeToolInvocations.has(invocation)
                    ) {
                      return;
                    }
                    const statusKey = `${statusPrefix}${key}`;
                    statusKeys.add(statusKey);
                    setStatus(statusKey, text);
                    hosted.publishUi();
                  },
                });
                invocationSignal.throwIfAborted();
                if (!isCurrent()) throw new Error("Native plugin session is unavailable");
                return result;
              } finally {
                this.nativeToolInvocations.delete(invocation);
                invocationSignal.removeEventListener("abort", clearStatuses);
                clearStatuses();
              }
            },
          }
        : {}),
      subagentOwner,
      cwd: input.cwd ?? input.workspacePath,
      sessionFile: input.sessionFile,
      parentSessionId: input.parentSessionId,
      omitHostExtensions: input.omitHostExtensions,
      loadExtensions: this.options.loadExtensions ?? true,
      memoryEnabled: input.memoryEnabled === true,
      // 没有记忆根的会话不注册注入扩展：侧聊和远端不该被注入 MEMORY.md。
      ...(input.memoryEnabled === true
        ? {
            memoryRoot: resolveWorkspaceMemoryRoot(input.workspacePath),
            memoryWorkspacePath: input.workspacePath,
          }
        : {}),
      checkPermission: async (request) => {
        await (owner ? owner.capabilities : initialPolicies)?.checkToolPolicy(
          request.toolName,
          request.args,
        );
        const check = this.toolChecks.get(input.sessionId);
        if (!check) return "allow";
        return check(request);
      },
    });
    const createPiSessionMs = elapsedMs(createStarted);
    const hosted = this.wrap(pi, {
      nativeTools,
      subagentOwner,
      sessionId: input.sessionId,
      identity: input.identity,
      workspacePath: input.workspacePath,
      cwd: input.cwd ?? input.workspacePath,
      sessionFile: pi.sessionFile ?? input.sessionFile,
      parentSessionId: input.parentSessionId,
      viaRegistry: input.viaRegistry ?? Boolean(input.parentSessionId),
      workId: input.parentSessionId ? input.sessionId : undefined,
      memoryCapable: input.memoryEnabled === true,
      memoryEnabled: input.memoryEnabled === true && input.memoryEnabledAtCreation === true,
    });
    hosted.capabilities = initialPolicies;
    owner = hosted;
    const registered = await this.register(hosted, input.priorReadMs ?? 0);
    // 真实会话登记成功后才占作用域租约：插件绑定只在 Host 手里有活会话时才能签发。
    const releaseNativePluginScope =
      this.options.capabilities?.nativePluginRuntimeOwner?.openSessionScope({
        reason: "open",
        sessionId: registered.hosted.sessionId,
        workspaceKey: registered.hosted.identity,
        workspacePath: registered.hosted.workspacePath,
      });
    if (releaseNativePluginScope)
      this.nativePluginScopeReleases.set(registered.hosted, releaseNativePluginScope);
    this.options.onConversationOpenTiming?.({
      sessionId: registered.hosted.sessionId,
      readJsonlMs: registered.readJsonlMs,
      createPiSessionMs,
      replayMs: registered.replayMs,
      bytes: registered.bytes,
      eventCount: registered.eventCount,
    });
    return registered.hosted;
  }

  private async listDir(dir: string, idFrom: "file" | "header"): Promise<PiStoredSummary[]> {
    let files: string[] = [];
    try {
      files = await readdir(dir);
    } catch {
      return [];
    }
    const summaries: PiStoredSummary[] = [];
    const targets = files.filter((file) => file.endsWith(".jsonl"));
    // 原来逐个 await 全量 readFile：2000 个会话 × 平均 500KB 就是列一次读 1GB、解析 1GB，
    // 峰值同时挂着 content 与 summaries。现在改成小批并发 + 单文件读取上限。
    for (let offset = 0; offset < targets.length; offset += SUMMARY_READ_CONCURRENCY) {
      const batch = targets.slice(offset, offset + SUMMARY_READ_CONCURRENCY);
      const results = await Promise.all(
        batch.map((file) => this.readStoredSummary(dir, file, idFrom)),
      );
      for (const summary of results) if (summary) summaries.push(summary);
    }
    return summaries;
  }

  /** 读一个 jsonl 的 summary；内存峰值被 `MAX_SUMMARY_READ_BYTES` 限制在单文件级别。 */
  private async readStoredSummary(
    dir: string,
    file: string,
    idFrom: "file" | "header",
  ): Promise<PiStoredSummary | null> {
    const sessionFile = join(dir, file);
    const head = await readFileHead(sessionFile, MAX_SUMMARY_READ_BYTES);
    if (!head) return null;
    const sessionTitle = head.truncated ? await readStoredSessionTitle(sessionFile) : undefined;
    const summary = readPiJsonl(head.content, { sessionTitle }).summary;
    if (!summary) return null;
    // 截断后 summary 的 lastActivityAt 只能看到文件前 1MB 的最后一条消息。jsonl 是 append-only
    // 的，mtime 就是真实的最后活动时间 —— 不修正的话「大而活跃」的会话会在侧栏里被排到很久
    // 不用的会话下面（打开会话后走全量读才会自愈）。
    const lastActivityAt = head.truncated
      ? Math.max(summary.lastActivityAt, head.mtimeMs)
      : summary.lastActivityAt;
    const stem = fileStem(file);
    const headerId = summary.sessionId;
    // Pi 分叉文件名是 timestamp_id。用整段文件名当会话 id 会和活会话的 header id 不是同一行。
    const sessionId =
      headerId && (idFrom === "header" || stem.endsWith(`_${headerId}`)) ? headerId : stem;
    const parentSessionId = sessionIdFromParentReference(summary.parentSession);
    return {
      sessionId,
      sessionFile,
      title: summary.title,
      createdAt: summary.createdAt,
      lastActivityAt,
      ...(summary.lastAssistantPreview
        ? { lastAssistantPreview: summary.lastAssistantPreview }
        : {}),
      ...(summary.cwd ? { cwd: summary.cwd } : {}),
      // 自引用是脏数据（旧版本把 id 写进了路径字段），不能当成一条边。
      ...(parentSessionId && parentSessionId !== sessionId ? { parentSessionId } : {}),
    };
  }

  private async findInRoot(
    root: string,
    sessionId: string,
    options: { decodeDir: boolean; match: "file" | "header" },
  ): Promise<PiStoredSession | null> {
    let dirs: string[] = [];
    try {
      dirs = await readdir(root);
    } catch {
      return null;
    }
    for (const dir of dirs) {
      const folder = join(root, dir);
      if (options.match === "file") {
        const sessionFile = join(folder, `${sessionId}.jsonl`);
        const hit = await this.readStored(sessionFile, sessionId, dir, options.decodeDir);
        if (hit) return hit;
        continue;
      }
      const hit = await this.findJsonlInDir(folder, sessionId, dir, options.decodeDir);
      if (hit) return hit;
      if (options.match === "header") {
        const nested = await this.findNestedJsonl(folder, sessionId, dir, 3);
        if (nested) return nested;
      }
    }
    return null;
  }

  /**
   * 文件名能对上就只读那一个文件。对不上再看首行 session id。
   * 打开慢是因为以前每个 jsonl 都整份读进来比 id。
   */
  private async findJsonlInDir(
    folder: string,
    sessionId: string,
    dir: string,
    decodeDir: boolean,
    strict = false,
  ): Promise<PiStoredSession | null> {
    let entries: string[] = [];
    try {
      if (strict && !(await lstat(folder)).isDirectory())
        throw new Error("Invalid Pi history directory");
      entries = await readdir(folder);
    } catch (error) {
      if (strict && (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return null;
    }
    const jsonl = entries.filter((entry) => entry.endsWith(".jsonl"));
    for (const file of jsonl) {
      if (!sessionFileNameMatches(file, sessionId)) continue;
      const hit = await this.readStored(join(folder, file), sessionId, dir, decodeDir, strict);
      if (hit) return hit;
    }
    for (const file of jsonl) {
      if (sessionFileNameMatches(file, sessionId)) continue;
      const sessionFile = join(folder, file);
      if (strict && !(await lstat(sessionFile).catch(() => undefined))?.isFile()) continue;
      const probe = await readSessionHeaderId(sessionFile);
      if (probe.status === "miss") continue;
      if (strict && probe.status === "unknown") continue;
      if (probe.status === "id" && probe.id !== sessionId) continue;
      const hit = await this.readStored(sessionFile, sessionId, dir, decodeDir, strict);
      if (hit) return hit;
    }
    return null;
  }

  private async findNestedJsonl(
    folder: string,
    sessionId: string,
    dir: string,
    depth: number,
  ): Promise<PiStoredSession | null> {
    if (depth < 0) return null;
    let entries: string[] = [];
    try {
      entries = await readdir(folder);
    } catch {
      return null;
    }
    for (const entry of entries) {
      if (entry.endsWith(".jsonl")) continue;
      const nestedFolder = join(folder, entry);
      const hit = await this.findJsonlInDir(nestedFolder, sessionId, dir, false);
      if (hit) return hit;
      const nested = await this.findNestedJsonl(nestedFolder, sessionId, dir, depth - 1);
      if (nested) return nested;
    }
    return null;
  }

  private async readStored(
    sessionFile: string,
    sessionId: string,
    dir: string,
    decodeDir: boolean,
    strict = false,
  ): Promise<PiStoredSession | null> {
    // 限定冷读不能把 IO 失败读成「没有历史」：除文件消失外一律上抛。
    if (strict) {
      const content = await readScopedHistoryFile(sessionFile);
      if (content === null) return null;
      const header = readSessionHeader(content);
      // 文件名只是定位索引，不能替代实际转录的会话身份。
      if (!header?.id) throw new Error("Invalid Pi history header");
      if (header.id !== sessionId) return null;
      const identity = decodeDir
        ? Buffer.from(dir, "base64url").toString("utf8")
        : (header.cwd ?? dir);
      return { sessionFile, sessionId, identity, workspacePath: header.cwd ?? identity, content };
    }
    const content = await readFile(sessionFile, "utf8").catch(() => "");
    if (!content) return null;
    const summary = readPiJsonl(content).summary;
    if (!summary) return null;
    const headerId = summary.sessionId;
    const stem = fileStem(sessionFile.split(/[\\/]/u).pop() ?? "");
    if (stem !== sessionId && headerId !== sessionId) return null;
    const parentSessionId = sessionIdFromParentReference(summary?.parentSession);
    const cwd = summary.cwd;
    let identity = dir;
    if (decodeDir) {
      try {
        identity = Buffer.from(dir, "base64url").toString("utf8") || dir;
      } catch {
        identity = dir;
      }
    } else {
      identity = cwd ?? dir;
    }
    return {
      sessionId,
      sessionFile,
      identity,
      workspacePath: cwd ?? identity,
      ...(parentSessionId && parentSessionId !== sessionId ? { parentSessionId } : {}),
    };
  }

  private async register(
    hosted: HostedSession,
    priorReadMs: number,
  ): Promise<{
    hosted: HostedSession;
    readJsonlMs: number;
    replayMs: number;
    bytes: number;
    eventCount: number;
  }> {
    // 读文件和解析算 readJsonlMs，重放单独记。混在一起就看不出几万行慢在 IO 还是 reducer。
    const readStarted = performance.now();
    const content = await readFile(hosted.sessionFile, "utf8").catch(() => "");
    const readMs = elapsedMs(readStarted);
    const hydrated = hosted.hydrateHistory(content);
    this.sessions.set(hosted.sessionId, hosted);
    if (this.options.createToolPermission) {
      this.toolChecks.set(hosted.sessionId, this.options.createToolPermission(hosted));
    }
    if (hosted.parentSessionId) {
      const set = this.children.get(hosted.parentSessionId) ?? new Set();
      set.add(hosted.sessionId);
      this.children.set(hosted.parentSessionId, set);
    }
    return {
      hosted,
      readJsonlMs: priorReadMs + readMs + hydrated.parseMs,
      replayMs: hydrated.replayMs,
      bytes: Buffer.byteLength(content),
      eventCount: hydrated.eventCount,
    };
  }

  private async loadToolPolicies(
    workspacePath: string,
    cwd: string,
  ): Promise<NativePluginCapabilityHost | undefined> {
    const load = this.options.capabilities?.capabilityBindings;
    if (!load) return undefined;
    const bindings = (await load(cwd)).filter((binding) =>
      binding.capabilities.includes("toolPolicy"),
    );
    if (bindings.length === 0) return undefined;
    return new NativePluginCapabilityHost({
      bindings,
      verify: this.options.capabilities?.verifyCapabilityBinding,
      workspacePath,
    });
  }

  private wrap(
    pi: PiSessionPort,
    meta: {
      nativeTools: { lifetime: AbortController };
      subagentOwner: LiveSubagentOwner;
      sessionId: string;
      identity: string;
      workspacePath: string;
      cwd: string;
      sessionFile: string;
      parentSessionId?: string;
      viaRegistry: boolean;
      workId?: string;
      memoryCapable: boolean;
      memoryEnabled: boolean;
    },
  ): HostedSession {
    const queue = new HostQueue();
    const ui = new ExtensionUiHost();
    const projector = new PiToV4Projector(meta.sessionId, `epoch:${meta.sessionId}`, {
      profile: this.options.profile,
      viaRegistry: meta.viaRegistry,
      workId: meta.workId,
    });
    const deltaListeners = new Set<(deltas: ConversationDelta[]) => void>();
    const historyCommitListeners = new Set<() => void>();
    const publishHistoryCommit = () => {
      for (const listener of historyCommitListeners) listener();
    };
    const notifyListeners = new Set<
      (message: string, notifyType: "info" | "warning" | "error") => void
    >();
    const pendingDeltas: ConversationDelta[] = [];
    const sessionAllowed = new Set<string>();
    const setCollaborationMode = (mode: string) => {
      if (mode === "plan" && goal.blocksModes)
        throw Object.assign(new Error("Unfinished Goal blocks Plan"), {
          reasonCode: "guard.goalModeActive",
        });
      ui.autoConfirm = mode === "yolo";
      const released = mode === "yolo" && ui.allowPendingApprovals();
      if (mode && mode !== projector.getSnapshot().config.mode) {
        emit(projector.setConfig({ mode }));
      }
      if (released) emit(projector.replaceInteractions(ui.snapshot().pending));
    };
    const emit = (deltas: ConversationDelta[]) => {
      if (deltas.length === 0) return;
      if (deltaListeners.size === 0) {
        for (const delta of deltas) pendingDeltas.push(delta);
        return;
      }
      for (const listener of deltaListeners) listener(deltas);
    };
    const openPlannotatorReview = (url: string) => emit([{ op: "embeddedBrowser.open", url }]);
    const unregisterBrowser = this.options.redirectPlannotatorToEmbeddedBrowser
      ? registerPlannotatorBrowserSession(meta.sessionId, openPlannotatorReview)
      : () => undefined;
    // 入队、删除、改写都走 replaceQueue。不推出去，界面看不到，也取消不了。
    projector.bindQueuePublish(emit);
    const applyModel = async (selection: SubmissionModel): Promise<boolean> => {
      const provider = selection.providerId.trim();
      const modelId = selection.modelId.trim();
      if (!provider || !modelId) return false;
      const thought = selection.thought?.trim();
      // 同值判定读 Pi session 的事实模型。投影 config 只是派生展示，与 Pi 脱节时
      // （例如上一次切换只 emit 了投影、session 实际没变）会让真实切换被当成
      // 同值 noop 永久吞掉（见 docs/specs/model-switch-runtime-ownership.md）。
      const current = pi.currentModel;
      const sameModel = current
        ? current.providerId === provider && current.modelId === modelId
        : projector.getSnapshot().config.provider === provider &&
          projector.getSnapshot().config.model === modelId;
      if (sameModel) {
        if (thought && thought !== projector.getSnapshot().config.thought) {
          pi.setThinkingLevel?.(mapThought(thought));
          emit(projector.setConfig({ thought }));
        }
        return true;
      }
      if (!pi.setModel) return false;
      const applied = await pi.setModel(provider, modelId, thought);
      if (applied === false) {
        // 目标模型不在 Pi ModelRuntime：过去这里静默沿用旧模型，界面却显示已切换。
        // 失败交给调用方上行（switchModelConfig）或 warn 降级（admission）。
        console.warn("pi-host model switch rejected: model not in runtime", {
          provider,
          modelId,
        });
        return false;
      }
      emit(
        projector.setConfig({
          provider,
          model: modelId,
          ...(thought ? { thought } : {}),
        }),
      );
      return true;
    };
    const extensionRuntime = {
      depth: 0,
      command: "",
      dismissed: false,
      noticeId: "",
      noticeText: "",
      uiReady: Promise.resolve() as Promise<unknown>,
    };
    const respondToExtensionUi = ui.respond.bind(ui);
    ui.respond = (response) => {
      const delivered = respondToExtensionUi(response);
      if (
        delivered &&
        "cancelled" in response &&
        response.cancelled &&
        extensionRuntime.depth > 0
      ) {
        // 只有当前待答项确实收到取消，才结束这条扩展命令的后续提问。
        extensionRuntime.dismissed = true;
      }
      return delivered;
    };
    const cancelPendingInteractions = () => {
      // 取消只属于当前扩展命令，不能污染以后发起的提问。
      if (extensionRuntime.depth > 0) extensionRuntime.dismissed = true;
      for (const item of ui.snapshot().pending) {
        ui.respond({ id: item.interactionId, cancelled: true });
      }
      emit(projector.replaceInteractions(ui.snapshot().pending));
    };
    const bridge = new CommandBridge(
      pi,
      queue,
      applyModel,
      (attachments) => {
        projector.noteUserAttachments(attachments);
      },
      {
        get uiReady() {
          return extensionRuntime.uiReady;
        },
        run: async (command, execute) => {
          // 嵌套命令按帧保存外层状态；内层结束不能把外层的决定带脏。
          const outerDismissed = extensionRuntime.dismissed;
          extensionRuntime.depth += 1;
          extensionRuntime.command = command;
          extensionRuntime.dismissed = false;
          extensionRuntime.noticeId = "";
          extensionRuntime.noticeText = "";
          try {
            emit(projector.setExtensionCommandActive(true));
            emit(projector.setExtensionNotice(null));
            await execute();
          } finally {
            extensionRuntime.depth = Math.max(0, extensionRuntime.depth - 1);
            extensionRuntime.command = "";
            // 作废状态只属于这条命令；留到命令结束之后会把后续工具提问全部静默取消。
            extensionRuntime.dismissed = extensionRuntime.depth > 0 ? outerDismissed : false;
            emit(projector.setExtensionCommandActive(extensionRuntime.depth > 0));
          }
        },
      },
      (text) => this.options.resolveDeclarativeCommand?.(meta.cwd, text) ?? Promise.resolve(undefined),
    );
    const goal = new HostedGoalController({
      sessionId: meta.sessionId,
      pi,
      queue,
      bridge,
      beforeAbort: () => {
        // Goal 关闭/暂停也要解除授权等待；仅由 Goal owner 在中止所属执行时调用。
        cancelPendingInteractions();
        projector.markAborted();
        abortInflightNetwork();
      },
      publish: (state, verifying) => {
        emit(projector.replaceGoal(state, verifying));
        projector.replaceQueue(queue.snapshot());
      },
      hasBackgroundWork: () =>
        projector
          .getSnapshot()
          .backgroundWorks.some(
            (work) => work.status === "running" || work.status === "resultPending",
          ) || (projector.getSnapshot().subagents?.running.length ?? 0) > 0,
      error: (error) => console.error("pi-host Goal failed", error),
      modeBlocked: () =>
        projector.getSnapshot().config.mode === "plan" ||
        Boolean(pi.isUiDesignMode?.()) ||
        Boolean(activePluginMode && activePluginModeExclusive),
    });
    bridge.goal = {
      get busy() {
        return goal.busy;
      },
      get blocksModes() {
        return goal.blocksModes;
      },
      submitQueued: (item, consumer) => goal.submit(goalQueueInput(item, consumer)),
      wake: () => goal.wake(),
    };
    const publishContext = () => {
      emit(projector.setCompactionModel(pi.compactionModel?.()));
      const usage = pi.contextUsage?.();
      if (!usage) return;
      emit(projector.setContextUsage(usage.used, usage.max, usage.breakdown));
    };
    let contextTimer: ReturnType<typeof setTimeout> | undefined;
    const publishContextNow = () => {
      if (contextTimer) {
        clearTimeout(contextTimer);
        contextTimer = undefined;
      }
      publishContext();
    };
    // ponytail: 250ms。Pi 每帧重绘；再密也只是字符估算。
    const publishContextSoon = () => {
      if (contextTimer) return;
      contextTimer = setTimeout(() => {
        contextTimer = undefined;
        publishContext();
      }, 250);
    };
    // 宿主唯一裁决的活跃插件模式状态与同步写入口。
    let activePluginMode: { pluginId: string; modeId: string } | null = null;
    let activePluginModeExclusive = false;

    const clearPluginSessionModeSync = () => {
      const prev = activePluginMode;
      if (!prev) return;
      activePluginMode = null;
      activePluginModeExclusive = false;
      hosted.capabilities?.setActiveMode(null);
      pi.setPluginModePromptSection?.(undefined);
      emit(projector.settleReviewHoldsForMode(prev.pluginId, prev.modeId));
      emit(projector.setConfig({ activePluginMode: null }));
      this.options.pluginGuiHub?.notifyModeChanged(meta.identity, meta.sessionId, prev, null);
    };

    const setPluginSessionMode = async (
      nextMode: { pluginId: string; modeId: string } | null,
    ): Promise<void> => {
      if (nextMode === null) {
        clearPluginSessionModeSync();
        return;
      }
      const pluginId = nextMode.pluginId.trim();
      const modeId = nextMode.modeId.trim();
      if (!pluginId || !modeId) {
        throw new Error("Invalid plugin mode reference");
      }
      const listed = this.options.capabilities?.listPluginModes
        ? await this.options.capabilities.listPluginModes(meta.cwd)
        : undefined;
      const modeEntry = listed?.find(
        (entry) => entry.pluginId === pluginId && entry.modeId === modeId,
      );
      if (listed && !modeEntry) {
        throw new Error(`Plugin mode "${pluginId}/${modeId}" is unavailable`);
      }
      const exclusive = modeEntry?.exclusive !== false;
      if (exclusive && goal.blocksModes) {
        throw Object.assign(new Error("Unfinished Goal blocks mode"), {
          reasonCode: "guard.goalModeActive",
        });
      }
      if (exclusive && pi.isUiDesignMode?.()) {
        applyUiDesignMode(false);
      }
      // 修复安全 fail-open：已有或预热会话创建后才启用插件时，需实时刷新 toolPolicy 绑定；
      // 若模式声明了 whenMode toolPolicy 但刷新后仍未装入，拒绝激活模式。
      const hasBoundPolicy = (host: NativePluginCapabilityHost | undefined) =>
        Boolean(
          host?.bindings.some(
            (binding) =>
              binding.pluginId === pluginId &&
              binding.contributions.some(
                (entry) => entry.kind === "toolPolicy" && entry.whenMode === modeId,
              ),
          ),
        );
      if (this.options.capabilities?.capabilityBindings && !hasBoundPolicy(hosted.capabilities)) {
        const refreshed = await this.loadToolPolicies(hosted.workspacePath, hosted.cwd);
        if (refreshed) {
          hosted.capabilities?.dispose();
          hosted.capabilities = refreshed;
        }
      }
      if (modeEntry?.hasToolPolicy && !hasBoundPolicy(hosted.capabilities)) {
        throw new Error(
          `Plugin mode "${pluginId}/${modeId}" requires its tool policy before activation`,
        );
      }
      const prev = activePluginMode;
      if (prev && (prev.pluginId !== pluginId || prev.modeId !== modeId)) {
        emit(projector.settleReviewHoldsForMode(prev.pluginId, prev.modeId));
      }
      activePluginMode = { pluginId, modeId };
      activePluginModeExclusive = exclusive;
      hosted.capabilities?.setActiveMode(activePluginMode);
      pi.setPluginModePromptSection?.(modeEntry?.promptSection);
      emit(projector.setConfig({ activePluginMode }));
      this.options.pluginGuiHub?.notifyModeChanged(
        meta.identity,
        meta.sessionId,
        prev,
        activePluginMode,
      );
    };

    const unbindGuiController = this.options.pluginGuiHub?.bindSessionController(
      meta.identity,
      meta.sessionId,
      {
        getActiveMode: () => (activePluginMode ? { ...activePluginMode } : null),
        requestModeChange: async (pluginId, modeId) => {
          if (modeId === null) {
            if (!activePluginMode || activePluginMode.pluginId !== pluginId) return false;
            clearPluginSessionModeSync();
            return true;
          }
          // 隔离边界：插件无权抢占或间接清除其他插件正在激活的模式。
          if (activePluginMode && activePluginMode.pluginId !== pluginId) {
            return false;
          }
          try {
            await setPluginSessionMode({ pluginId, modeId });
            return true;
          } catch {
            return false;
          }
        },
        beginReviewHold: (pluginId, holdId, options) => {
          emit(projector.beginReviewHold(pluginId, holdId, options));
        },
        settleReviewHold: (pluginId, holdId) => {
          emit(projector.settleReviewHold(pluginId, holdId));
        },
      },
    );

    // UI 设计模式的唯一写入口：同时翻会话内存状态和 `ui-design` 状态键。
    // 勾选、约束提示词和关掉模式后的写入限制都读这一个键。
    const applyUiDesignMode = (enabled: boolean) => {
      if (enabled && goal.blocksModes)
        throw Object.assign(new Error("Unfinished Goal blocks UI mode"), {
          reasonCode: "guard.goalModeActive",
        });
      if (enabled && activePluginMode && activePluginModeExclusive) {
        clearPluginSessionModeSync();
      }
      if (!pi.setUiDesignMode) return;
      pi.setUiDesignMode(enabled);
      handleUi({
        type: "extension_ui_request",
        id: randomUUID(),
        method: "setStatus",
        statusKey: UI_DESIGN_STATUS_KEY,
        statusText: enabled ? UI_DESIGN_STATUS_TEXT : undefined,
      });
    };
    const handleUi = (event: Extract<PiHostEvent, { type: "extension_ui_request" }>) => {
      // dismiss 只属于扩展命令：命令外（工具发起的提问）一律照常弹给界面。
      if (
        extensionRuntime.depth > 0 &&
        extensionRuntime.dismissed &&
        (event.method === "select" ||
          event.method === "confirm" ||
          event.method === "input" ||
          event.method === "editor" ||
          event.method === "ask" ||
          event.method === "custom")
      ) {
        ui.respond({ id: event.id, cancelled: true });
        emit(projector.replaceInteractions(ui.snapshot().pending));
        return;
      }
      const next = ui.handle(event);
      emit(projector.replaceInteractions(next.pending));
      emit(projector.replaceWidgets(next.widgets));
      emit(projector.replaceStatuses(next.statuses));
      for (const effect of next.sideEffects) {
        if (effect.kind === "notify") {
          if (extensionRuntime.depth > 0 && effect.message.trim()) {
            // 连续 notify 叠进同一个弹窗，不写进对话。
            extensionRuntime.noticeText = extensionRuntime.noticeText
              ? `${extensionRuntime.noticeText}\n${effect.message}`
              : effect.message;
            if (!extensionRuntime.noticeId) extensionRuntime.noticeId = randomUUID();
            emit(
              projector.setExtensionNotice({
                id: extensionRuntime.noticeId,
                command: extensionRuntime.command,
                text: extensionRuntime.noticeText,
              }),
            );
          }
          for (const listener of notifyListeners) listener(effect.message, effect.notifyType);
          // 插件不 spawn 的路径（none 值、远程会话）拦截拿不到地址，
          // 从部署通知里的会话地址交给内置浏览器；重复地址由交付入口去重。
          if (this.options.redirectPlannotatorToEmbeddedBrowser) {
            const reviewUrl = plannotatorSessionNotifyUrl(effect.message, process.env);
            if (reviewUrl) deliverPlannotatorSessionUrl(meta.sessionId, reviewUrl);
          }
          // 关掉审查页、没有批注或只是批准时，插件不发新消息。工作中要在这里收口。
          if (isPlannotatorReviewDismissed(effect.message)) {
            // 会话固定端口时前后两轮审查同地址，关掉之后要能再开一次。
            forgetPlannotatorSessionUrls(meta.sessionId);
            emit(projector.finishOpenPlanReview());
          }
          // UI 设计模式：本模式自己打开的审查被批准、或 Done 且没留批注，模式就该退场，
          // 否则 `ui_design` 提示词一直限制产品代码。直接关掉页面不算 done，只清配对。
          if (isAnnotationReviewNotice(effect.message)) {
            const settledByDesign = pi.settleDesignReview?.() === true;
            if (settledByDesign && isAnnotationReviewDone(effect.message)) applyUiDesignMode(false);
          }
        }
        if (effect.kind === "title") emit(projector.setTitle(effect.title, "generated"));
      }
    };
    let subagentUsageTimer: ReturnType<typeof setTimeout> | undefined;
    let subagentKey = "";
    const handoff = new Set<string>();
    const history = createSubagentHistory(
      async () => {
        const settling = new Set(handoff);
        // 读到旧转录后子会话可能已释放，交给结算触发的下一轮扫描确认终态。
        const runningIds = new Set(
          listLiveSubagents(meta.subagentOwner).map((child) => child.childSessionId),
        );
        const children = await listPiSubagentChildren({
          parentSessionFile: pi.sessionFile ?? meta.sessionFile,
          parentSessionId: meta.sessionId,
        });
        for (const child of listLiveSubagents(meta.subagentOwner))
          runningIds.add(child.childSessionId);
        for (const id of handoff) {
          if (!settling.has(id)) runningIds.add(id);
        }
        for (const id of settling) handoff.delete(id);
        return children.filter((child) => !runningIds.has(child.childSessionId));
      },
      () => publishSubagents(),
    );
    const publishSubagents = () => {
      const live = listLiveSubagents(meta.subagentOwner);
      const visible = live.filter((child) => !child.stopping);
      const next = {
        revision: history.current.revision,
        childSessionIds: [
          ...new Set([
            ...live.map((child) => child.childSessionId),
            ...handoff,
            ...history.current.ended.map((child) => child.childSessionId),
          ]),
        ],
        running: visible.map((child) => {
          const model = child.getModel();
          const subagentType = child.agentName || "subagent";
          return {
            childSessionId: child.childSessionId,
            subagentType,
            title: child.title || subagentType,
            status: "running" as const,
            startedAt: child.startedAt,
            ...(model.provider && model.model
              ? {
                  modelProvider: model.provider,
                  modelId: model.model,
                  ...(model.thought ? { thought: model.thought } : {}),
                }
              : {}),
            ...(child.usage ? { usage: child.usage } : {}),
          };
        }),
        endedTotal: history.current.ended.length,
        ...(history.failed ? { historyReadFailed: true } : {}),
      };
      const key = JSON.stringify(next);
      if (key === subagentKey) return;
      subagentKey = key;
      const works = subagentControlWorks(next.running, hasLiveSubagent);
      emit(projector.replaceSubagentState(next, works));
      goal.wake();
    };
    // 侧栏读的是子会话 jsonl，不是正在写它的那个 runtime。不重读的话工具停在打开瞬间，工时也被收成 1 秒。
    let historyWatch: ReturnType<typeof setInterval> | undefined;
    let lastHistory = "";
    let historyPainting = false;
    const stopHistoryWatch = () => {
      if (!historyWatch) return;
      clearInterval(historyWatch);
      historyWatch = undefined;
    };
    const applyStoredTitle = (summary: ReturnType<typeof readPiJsonl>["summary"]) => {
      if (!summary?.title) return;
      const current = projector.getSnapshot().meta;
      if (
        !shouldApplyStoredSessionTitle({
          currentTitle: current.title,
          currentTitleSource: current.titleSource,
          storedTitle: summary.title,
          storedTitleNamed: summary.named,
        })
      ) {
        return;
      }
      emit(projector.setTitle(summary.title, "generated"));
    };
    const paintHistory = (content: string, settle: boolean) => {
      if (historyPainting) return;
      historyPainting = true;
      try {
        lastHistory = content;
        const parsed = readPiJsonl(content, { settle });
        emit(projector.reload(parsed.events));
        applyStoredTitle(parsed.summary);
      } finally {
        historyPainting = false;
      }
    };
    const startHistoryWatch = () => {
      if (historyWatch || !hasLiveSubagent(meta.sessionId)) return;
      historyWatch = setInterval(() => {
        void (async () => {
          if (historyPainting || pi.isStreaming) return;
          const live = hasLiveSubagent(meta.sessionId);
          const content = await readFile(meta.sessionFile, "utf8").catch(() => "");
          if (!live) {
            stopHistoryWatch();
            if (content) paintHistory(content, true);
            return;
          }
          if (!content || content === lastHistory) return;
          paintHistory(content, false);
        })();
      }, 1000);
    };
    const unsubscribeLiveSubagents = subscribeLiveSubagents((event) => {
      if (event.owner !== meta.subagentOwner) return;
      if (event.kind === "updated") {
        subagentUsageTimer ??= setTimeout(() => {
          subagentUsageTimer = undefined;
          publishSubagents();
        }, 400);
        return;
      }
      // 生命周期来自活表，不能被文件写入或高频用量更新拖住。
      // 结算到历史提交之间保留 ID，否则侧栏会把仍存在的子会话标签关掉。
      if (event.kind === "settled") handoff.add(event.childSessionId);
      publishSubagents();
      if (event.kind === "settled") void history.refresh();
    });
    publishSubagents();
    const unsubscribePersisted =
      pi.notePersistedMessage?.((notice) => {
        if (notice.role === "user" && notice.picodeInput) {
          emit(projector.bindPersistedUserEntry(notice.picodeInput, notice.entryId));
          goal.notePersisted(notice.picodeInput, notice.entryId);
        } else if (notice.role === "assistant") {
          emit(projector.bindPersistedEntry(notice.entryId, notice.toolCallIds));
        }
        publishHistoryCommit();
      }) ?? (() => undefined);
    const titleGate = createSessionFirstGate();
    let pendingTitleName: string | undefined;
    let forkTitle: ForkTitlePlaceholder | undefined;
    // 手改标题、或者已经换成总结标题后，占位就失效，不再自动覆盖。
    const currentForkTitlePlaceholder = () =>
      forkTitle && projector.getSnapshot().meta.title === forkTitle.placeholder
        ? forkTitle
        : undefined;
    const titleNameWritable = () => {
      if (titleGate.closed || pi.isStreaming || pi.isCompacting || pi.isIdle === false) {
        return false;
      }
      const title = projector.getSnapshot().meta.title;
      const name = pi.sessionName?.trim() ?? "";
      // 分支占位标题本来就写成 custom，它就是要被替掉的那个名字。
      if (currentForkTitlePlaceholder() || (pendingTitleName && title === pendingTitleName)) {
        return name !== title;
      }
      return projector.getSnapshot().meta.titleSource !== "custom" && !name;
    };
    const flushPendingTitleName = () => {
      const title = pendingTitleName;
      if (!title || !titleNameWritable()) return;
      pendingTitleName = undefined;
      pi.setSessionName?.(title);
    };
    const unsubscribe = pi.subscribe((event: PiHostEvent) => {
      goal.onEvent(event);
      if (this.options.redirectPlannotatorToEmbeddedBrowser) {
        notePlannotatorBrowserSession(meta.sessionId);
        if (event.type === "agent_start") setPlannotatorBrowserStreaming(meta.sessionId, true);
        if (event.type === "agent_end" || event.type === "agent_settled") {
          setPlannotatorBrowserStreaming(meta.sessionId, false);
        }
      }
      try {
        if (event.type === "extension_ui_request") {
          handleUi(event);
          return;
        }
        if (event.type === "message_start" && event.message.role === "user") {
          const identity = event.message.picodeInput;
          // Pi 已消费的 GUIDE 才能退出 HostQueue；投影在 apply 内与 userInput 同批发布。
          if (identity) {
            const pending = queue
              .snapshot()
              .items.find(
                (item) =>
                  item.sourceCommandId === identity.sourceCommandId &&
                  item.clientId === identity.clientId,
              );
            if (pending?.delivery.admitted === "guide") queue.consume(identity.sourceCommandId);
          }
        }
        if (pi.consumeDesignReviewOpened?.()) emit(projector.holdDesignReview());
        emit(projector.apply(event));
        // 停止之后 Pi 仍可能把重试的下一跳发出来。再 abort 一次，别让它接着跑。
        if (
          projector.wantsStop() &&
          (event.type === "agent_start" || event.type === "auto_retry_start")
        ) {
          abortInflightNetwork();
          void pi.abort();
        }
        const usageWhen = contextUsagePublish(event);
        if (usageWhen === "now") publishContextNow();
        else if (usageWhen === "soon") publishContextSoon();
        const turnDone =
          event.type === "agent_settled" || (event.type === "agent_end" && !event.willRetry);
        // 手动压缩不发 agent_end。轮次里的自动压缩仍在 streaming，那时不能把队列提前 prompt。
        const compactDone = event.type === "compaction_end" && !pi.isStreaming;
        // 助手回复已经开始，会话请求在飞，总结可以并行。整轮被打断、还没有助手消息时也要放行。
        if (
          (event.type === "message_start" && event.message.role === "assistant") ||
          (event.type === "agent_end" && event.willRetry !== true)
        ) {
          titleGate.sessionGoesFirst();
        }
        // 用户消息落地就排上总结。请求等会话自己的模型请求发出后再并行，不能抢先把页面停在标题上。
        if (shouldAutoSummarizeTitle(event)) {
          const snapshot = projector.getSnapshot();
          const pendingForkTitle = currentForkTitlePlaceholder();
          const titleStillEligible = () => {
            if (titleGate.closed) return false;
            // 分支占位标题。手改或替换后占位失效，别再把标题改回去。
            if (currentForkTitlePlaceholder()) return true;
            const latest = projector.getSnapshot();
            return latest.meta.titleSource !== "custom" && !pi.sessionName?.trim();
          };
          scheduleLiveSessionTitleSummary({
            sessionId: meta.sessionId,
            parentSessionId: meta.parentSessionId,
            titleSource: snapshot.meta.titleSource,
            sessionName: pi.sessionName,
            ...(pendingForkTitle ? { forkTitle: pendingForkTitle } : {}),
            rows: snapshot.rows.window,
            fallbackProvider: snapshot.config.provider,
            fallbackModel: snapshot.config.model,
            ready: () => titleGate.ready(),
            ...(this.options.completeTitlePrompt
              ? { complete: this.options.completeTitlePrompt }
              : {}),
            ...(this.options.readTitleSummarySettings
              ? { readSettings: this.options.readTitleSummarySettings }
              : {}),
            stillEligible: titleStillEligible,
            commit: (title) => {
              if (!titleStillEligible()) return;
              // 分支占位标题已经是 custom，只能再用 custom 写一次；结果仍带分支标记。
              const branched = currentForkTitlePlaceholder() !== undefined;
              const next = branched ? branchedSessionTitle(title) : title;
              emit(projector.setTitle(next, branched ? "custom" : "generated"));
              // session_info 会把 jsonl 叶子换掉。流式中途写会把正在生成的分支截断，页面停在标题上。
              pendingTitleName = next;
              flushPendingTitleName();
            },
          });
        }
        if (turnDone || compactDone) {
          // 记忆抽取只跟主轮次结束走一次；agent_settled 会紧随 agent_end 再发一次。
          if (event.type === "agent_end" && !event.willRetry) {
            memoryTurnsSinceExtraction += 1;
            void scheduleWorkspaceMemoryExtraction().catch(() => undefined);
          }
          // 上一轮的 agent_end 可能先于 isStreaming 落下。这时 prompt 会抛
          // "already processing"，没人接的 rejection 会把 agent 进程打退出。
          if (pi.isStreaming || pi.isCompacting || pi.isIdle === false) return;
          flushPendingTitleName();
          void bridge
            .drainNext()
            .then((drained) => {
              if (drained) projector.replaceQueue(queue.snapshot());
            })
            .catch((error: unknown) => {
              console.error("pi-host queue drain failed", error);
            });
        }
      } catch (error) {
        console.error("pi-host event apply failed", event.type, error);
      }
    });
    let summarizingBranch = false;
    const workspaceMemoryRoot = resolveWorkspaceMemoryRoot(meta.workspacePath);
    let memoryExtractionController: AbortController | undefined;
    let memoryExtractionRunning = false;
    // 连续续抽计数：正常调度时清零，续抽时累加。
    let memoryExtractionChain = 0;
    // 读开关是异步的：先占位再开始，避免同一轮重复调度。
    let memoryExtractionScheduling = false;
    // 抽取频率闸门：3 个 turn 或 10 分钟，先到者触发。窗口从会话创建开始算。
    let memoryTurnsSinceExtraction = 0;
    let memoryLastExtractionAt = Date.now();
    // 抽取游标：上次抽取覆盖到的最后一个 turn。抽取要喂「自上次以来的全部对话」，
    // 只喂最后一轮会把闸门窗口中间几轮里用户交代的规则永久漏掉。
    let memoryExtractionCursor: string | undefined;
    // 记忆抽取是 turn 后的旁路：失败、超时、输出非法都不影响本轮结果。
    const scheduleWorkspaceMemoryExtraction = async (options: { force?: boolean } = {}) => {
      // 能力位不随开关变；开关每轮重读，不缓存成会话状态（缓存的旧值会让
      // “中途打开开关”只对注入生效）。
      if (!meta.memoryCapable || memoryExtractionRunning || memoryExtractionScheduling) return;
      memoryExtractionScheduling = true;
      try {
        if (!(await readWorkspaceMemoryEnabled(meta.workspacePath).catch(() => false))) return;
        const model = pi.currentModel;
        if (!model) return;
        const window = projector.getSnapshot().rows.window;
        // 门禁、transcript 与游标必须看同一个区间：扫描整个窗口时，历史里一次直接写入
        // 就会把整个会话后续的抽取永久关掉。
        const rows = selectWorkspaceMemoryExtractionRows(window, memoryExtractionCursor);
        const transcript = buildWorkspaceMemoryTranscript(rows);
        if (!transcript.text.trim()) return;
        if (transcript.oversizedTurnId !== undefined) {
          // 单个 turn 自己就超预算：只喂了它的开头，尾部抽不到。行为不改，但要让丢失可见。
          console.warn("pi-host workspace memory turn exceeds transcript budget", {
            turnId: transcript.oversizedTurnId,
            chars: transcript.text.length,
          });
        }
        // 本区间里主模型已直接写过记忆时不再抽取：两条写入路径会留下同一事实的两份。
        // 只看刚结束的那一轮：历史里的写入已经落盘，再拿它拦后续抽取会把整场会话卡住。
        if (
          containsDirectWorkspaceMemoryWrite(currentWorkspaceMemoryTurnRows(rows), {
            workspacePath: meta.workspacePath,
            memoryRoot: workspaceMemoryRoot,
          })
        ) {
          return;
        }
        // 只有工具回执 / 后台结果 / 合成消息的区间不值得抽取。
        if (!containsEligibleWorkspaceMemoryUserProse(rows)) return;
        if (
          !options.force &&
          !shouldRunWorkspaceMemoryExtraction({
            turnsSinceLast: memoryTurnsSinceExtraction,
            elapsedMs: Date.now() - memoryLastExtractionAt,
          })
        ) {
          return;
        }
        // 只有正常调度才重置连续续抽计数，否则上限形同虚设。
        if (!options.force) memoryExtractionChain = 0;
        memoryTurnsSinceExtraction = 0;
        memoryLastExtractionAt = Date.now();
        memoryExtractionRunning = true;
        const controller = new AbortController();
        memoryExtractionController = controller;
        const timeout = setTimeout(() => controller.abort(), 60_000);
        void (async () => {
          let continueChain = false;
          const cursorBefore = memoryExtractionCursor;
          try {
            // 主模型可能刚直接写过记忆却没补索引行：先对账，让抽取看到的索引与磁盘一致，
            // 否则抽取会把「索引里没有」误判成可以删。
            await reconcileWorkspaceMemoryIndex(workspaceMemoryRoot).catch(() => null);
            const [index, manifest] = await Promise.all([
              readWorkspaceMemoryIndex(workspaceMemoryRoot),
              readWorkspaceMemoryManifest(workspaceMemoryRoot),
            ]);
            const prompt = buildWorkspaceMemoryExtractionPrompt({
              transcript: transcript.text,
              index,
              manifest,
            });
            const complete = this.options.completeMemoryPrompt ?? completePiPrompt;
            // 项目可以单独指定抽取模型；只有模型已从目录删除时才回退会话模型。
            // 请求失败或空响应不回退：那是一次失败，不是“没配”。
            const configuredModel = await readWorkspaceMemoryModel(meta.workspacePath).catch(
              () => null,
            );
            const catalog = pi.listModels?.() ?? [];
            const usable =
              configuredModel &&
              catalog.some(
                (entry) =>
                  entry.providerId === configuredModel.providerId &&
                  entry.modelId === configuredModel.modelId,
              )
                ? configuredModel
                : null;
            const response = await complete({
              providerId: usable?.providerId ?? model.providerId,
              modelId: usable?.modelId ?? model.modelId,
              system: "You maintain persistent workspace memory. Return only the requested JSON.",
              prompt,
              signal: controller.signal,
            });
            if (!response || controller.signal.aborted) return;
            const patch = parseWorkspaceMemoryPatch(response);
            if (!patch) return;
            const { applied, skipped } = await applyWorkspaceMemoryPatch(
              workspaceMemoryRoot,
              patch,
              {
                expectedIndex: index,
                truncatedFiles: manifest
                  .filter((entry) => entry.truncated)
                  .map((entry) => entry.name),
              },
            );
            if (skipped.length > 0) {
              // 部分跳过不能当成整份成功；只有什么都没落盘时才不推游标，
              // 否则重跑会把已经 append 的内容再写一遍。
              console.warn("pi-host workspace memory patch partially skipped", {
                skipped,
                applied,
              });
            }
            // 只有真正落盘才推进游标：解析失败或写入异常时保留这段对话，下次重抽。
            // 游标推进到 transcript 实际覆盖到的 turn，不是窗口最后一个：被字符预算
            // 截除的轮次下次还要抽。
            if (applied > 0 || skipped.length === 0) {
              const advanced =
                transcript.coveredUntilTurnId !== undefined &&
                transcript.coveredUntilTurnId !== cursorBefore;
              memoryExtractionCursor = transcript.coveredUntilTurnId ?? memoryExtractionCursor;
              // 游标后面还有 turn（本轮被截断，或抽取期间又来了新 turn）：立即续抽，
              // 否则只能等下一个 3 轮 / 10 分钟闸门——用户停在这里，尾段就永远不抽。
              continueChain =
                advanced &&
                selectWorkspaceMemoryExtractionRows(
                  projector.getSnapshot().rows.window,
                  memoryExtractionCursor,
                ).some((row) => row.turnId !== undefined);
            }
            // 抽取刚确认过的记忆会被刷新 lastConfirmed，这里顺手清掉确实过期的。
            const { removed } = await pruneExpiredWorkspaceMemories(workspaceMemoryRoot, {
              expiryDays: await readWorkspaceMemoryExpiryDays(meta.workspacePath).catch(
                () => WORKSPACE_MEMORY_DEFAULT_EXPIRY_DAYS,
              ),
            });
            if (removed.length > 0) {
              console.info("pi-host workspace memory pruned", {
                count: removed.length,
                files: removed,
              });
            }
          } catch (error) {
            if (!controller.signal.aborted) {
              console.warn("pi-host workspace memory extraction failed", error);
            }
          } finally {
            clearTimeout(timeout);
            memoryExtractionRunning = false;
            if (memoryExtractionController === controller) memoryExtractionController = undefined;
          }
          if (!continueChain) {
            memoryExtractionChain = 0;
            return;
          }
          if (memoryExtractionChain >= WORKSPACE_MEMORY_EXTRACTION_CHAIN_LIMIT) {
            console.warn("pi-host workspace memory extraction chain capped", {
              limit: WORKSPACE_MEMORY_EXTRACTION_CHAIN_LIMIT,
            });
            return;
          }
          memoryExtractionChain += 1;
          void scheduleWorkspaceMemoryExtraction({ force: true }).catch(() => undefined);
        })();
      } finally {
        memoryExtractionScheduling = false;
      }
    };
    extensionRuntime.uiReady = Promise.resolve(
      pi.bindUi?.(createHostExtensionUi(ui, handleUi)),
    ).catch(() => undefined);
    if (pi.currentModel) {
      // 档位读 Pi 的活事实与可用档位接口：冷恢复时硬编码 medium
      // 会在只支持 low/high/max 的模型上留下非法档位，桌面端因此无法提交。
      const levels = pi.thoughtLevels?.() ?? [];
      const live = pi.thinkingLevel;
      projector.setConfig({
        provider: pi.currentModel.providerId,
        model: pi.currentModel.modelId,
        ...(live ? { thought: live } : {}),
        ...(levels.length > 0 ? { thoughtLevels: levels } : {}),
      });
    }
    publishContext();
    let disposing: Promise<void> | undefined;
    const hasResidencyBlockingWork = () => {
      const snapshot = projector.getSnapshot();
      // reload 没有模型回合；consumer 本身也要阻止常驻池把正在重建的 runtime 回收。
      return (
        queue.consumerReleased !== undefined ||
        goal.busy ||
        piHostBlocksResidency({
          pi,
          phase: snapshot.control.phase,
          activeWorkCount: snapshot.control.activeWorks.length,
          queuedCount: queue.snapshot().items.length,
          branchSummary: summarizingBranch || projector.isBranchSummaryRunning(),
          backgroundActive: snapshot.backgroundWorks.some(
            (work) => work.status === "running" || work.status === "resultPending",
          ),
          pendingInteraction: snapshot.pendingInteractions.length > 0,
          runningSubagents: listLiveSubagents(meta.subagentOwner).length,
        })
      );
    };
    const hosted: HostedSession = {
      mcpTaps: pi.mcpTaps,
      sessionId: meta.sessionId,
      identity: meta.identity,
      workspacePath: meta.workspacePath,
      cwd: meta.cwd,
      sessionFile: meta.sessionFile,
      readSubagentDirectory: async () => ({
        view: await history.read(),
        projection: projector.getSnapshot().subagents,
      }),
      parentSessionId: meta.parentSessionId,
      workId: meta.workId,
      memoryCapable: meta.memoryCapable,
      memoryEnabledAtCreation: meta.memoryEnabled,
      projector,
      queue,
      ui,
      bridge,
      goal,
      viaRegistry: meta.viaRegistry,
      listModels: () => pi.listModels?.() ?? (pi.currentModel ? [pi.currentModel] : []),
      listSkills: () => pi.listSkills?.() ?? [],
      listSlashCommands: () => pi.listSlashCommands?.() ?? [],
      get isIdle() {
        return !goal.busy && (pi.isIdle ?? !pi.isStreaming);
      },
      get hasResidencyBlockingWork() {
        return hasResidencyBlockingWork();
      },
      reloadResources: () =>
        reloadHostedSessionResources({
          pi,
          queue,
          hasBlockingWork: hasResidencyBlockingWork,
          beforeReload: () => meta.nativeTools.lifetime.abort(),
          afterReload: async () => {
            const nextPolicies = await this.loadToolPolicies(hosted.workspacePath, hosted.cwd);
            if (this.get(meta.sessionId) !== hosted) return;
            // 同一会话只在新策略已读取后切换；读取失败不撤掉旧门禁。
            hosted.capabilities?.dispose();
            hosted.capabilities = nextPolicies;
            if (activePluginMode) {
              const listedModes = this.options.capabilities?.listPluginModes
                ? await this.options.capabilities.listPluginModes(hosted.cwd).catch(() => [])
                : undefined;
              const stillAvailable =
                !listedModes ||
                listedModes.some(
                  (entry) =>
                    entry.pluginId === activePluginMode!.pluginId &&
                    entry.modeId === activePluginMode!.modeId,
                );
              if (!stillAvailable) {
                clearPluginSessionModeSync();
              } else {
                nextPolicies?.setActiveMode(activePluginMode);
              }
            }
            meta.nativeTools.lifetime = new AbortController();
            // 重载可能换了插件集合或安装代次：会话作用域换代，代次按当前安装重装配。
            const previous = this.nativePluginScopeReleases.get(hosted);
            const release = this.options.capabilities?.nativePluginRuntimeOwner?.openSessionScope({
              reason: "reload",
              sessionId: meta.sessionId,
              workspaceKey: meta.identity,
              workspacePath: hosted.workspacePath,
            });
            if (release) {
              previous?.();
              this.nativePluginScopeReleases.set(hosted, release);
            }
            publishContext();
          },
        }),
      // 开关随时可改：每次要用时重读项目配置，权限判定、注入与抽取都看到最新值。
      // 能力位为 false 的会话（侧聊、远端）永远不读，避免读到本地同名目录。
      readMemoryEnabled: async () =>
        meta.memoryCapable &&
        (await readWorkspaceMemoryEnabled(meta.workspacePath).catch(() => false)),
      waitTurn: () => pi.waitTurn?.() ?? Promise.resolve(),
      abort: async () => {
        cancelPendingInteractions();
        if (summarizingBranch) {
          pi.abortBranchSummary?.();
          return;
        }
        await goal.pause();
        // 审查等待时模型已经停了，abort 不会再来一轮 agent_end。停止键要自己收口。
        if (pi.isIdle ?? !pi.isStreaming) {
          emit(projector.finishOpenPlanReview());
          emit(projector.settleAllReviewHolds());
        }
      },
      continueAfterError: () => {
        if (!pi.continueAfterError) return Promise.reject(new Error("continue unsupported"));
        return pi.continueAfterError();
      },
      cancelManagedProcess: async (workId) => {
        // 子会话的 workId 就是子会话 id。交给注册表里的子会话处理，不中止父会话。
        if (abortLiveSubagent(workId, meta.subagentOwner)) return "killed";
        if (hasLiveSubagent(workId)) return "missing";
        return "unrelated";
      },
      setRunningSubagentModel: (input) =>
        setLiveSubagentModel(
          input.childSessionId,
          {
            provider: input.provider,
            model: input.model,
            thought: input.thought,
          },
          meta.subagentOwner,
        ),
      compact: () => pi.compact(),
      setModel: async (provider, modelId, thought) => {
        // 切换失败必须上行：静默成功会让 UI 停在“已切换”而 runtime 仍是旧模型。
        const applied = await applyModel({ providerId: provider, modelId, thought });
        publishContext();
        if (!applied) {
          throw Object.assign(new Error(`model not available in runtime: ${provider}/${modelId}`), {
            reasonCode: "model.notInRuntime",
          });
        }
      },
      // switchModelConfig 的 noop 判定与结果校验都必须看 Pi 事实，不能看投影。
      getCurrentModelSelection: () => {
        const current = pi.currentModel;
        if (!current) return undefined;
        const thought = projector.getSnapshot().config.thought;
        return {
          providerId: current.providerId,
          modelId: current.modelId,
          ...(thought ? { options: { reasoningLevel: thought } } : {}),
        };
      },
      setThinkingLevel: (level) => {
        pi.setThinkingLevel?.(mapThought(level));
        // 协议层不再伪造 Core 选模事件，真实 setter 必须把档位变化发布给所有订阅者。
        emit(projector.setConfig({ thought: level }));
      },
      setSessionName: (name) => {
        pi.setSessionName?.(name);
      },
      publishCustomTitle: (title) => {
        // 用户已经改了名字，等落盘的自动标题就不用再写了。
        pendingTitleName = undefined;
        emit(projector.setTitle(title, "custom"));
        pi.setSessionName?.(title);
      },
      markForkTitlePlaceholder: (placeholder, userCountBeforeFork) => {
        forkTitle = { placeholder, userCountBeforeFork };
      },
      forkTitlePlaceholder: () => currentForkTitlePlaceholder(),
      branchFrom: pi.branchFrom,
      noteBranchSummary: (active) => {
        emit(projector.noteBranchSummary(active));
      },
      resumeAt: (request) =>
        runSessionResume({
          pi,
          request,
          reload: (events) => {
            emit(projector.reload(events));
          },
          setSummarizing: (active) => {
            summarizingBranch = active;
            emit(projector.noteBranchSummary(active));
          },
          releaseStop: () => {
            projector.releaseStop();
          },
          publishContext,
          publishHistoryCommit,
        }),
      captureAbandonedBranch: (request) => pi.captureAbandonedBranch?.(request),
      summarizeAbandoned: (captured, request) => {
        summarizingBranch = true;
        emit(projector.noteBranchSummary(true));
        return (async () => {
          let summaryText = "";
          let historyCommitted = false;
          try {
            const result = await pi.summarizeAbandonedBranch?.(captured, {
              ...(request.customInstructions
                ? { customInstructions: request.customInstructions }
                : {}),
              ...(request.label ? { label: request.label } : {}),
            });
            if (!result || result.cancelled) return;
            summaryText = result.summary?.trim() ?? "";
            historyCommitted = result.historyCommitted === true;
          } catch (error) {
            console.error("pi-host branch summary failed", error);
          } finally {
            summarizingBranch = false;
            // 先撤掉「正在总结」。这一行的删除会裁掉它后面的内容，摘要得等它撤完再补。
            emit(projector.noteBranchSummary(false));
          }
          if (!summaryText) return;
          if (pi.contextEvents) emit(projector.reload(pi.contextEvents()));
          const alreadyShown = projector
            .getSnapshot()
            .rows.window.some(
              (row) =>
                row.kind === "timelineMarker" &&
                row.marker.type === "branchSummary" &&
                row.marker.summary === summaryText,
            );
          if (!alreadyShown) emit(projector.appendBranchSummary(summaryText));
          if (historyCommitted) publishHistoryCommit();
        })();
      },
      readSessionTree: () => pi.readTree?.() ?? [],
      labelSessionEntry: (entryId, label) => {
        assertBranchSummaryIdle(projector);
        pi.labelEntry?.(entryId, label);
        return pi.readTree?.() ?? [];
      },
      deleteSessionBranch: (entryId) => {
        assertBranchSummaryIdle(projector);
        if (pi.isCompacting || pi.isStreaming) {
          throw Object.assign(new Error("Wait for the current response to finish"), {
            reasonCode: "guard.sessionTreeBusy",
          });
        }
        if (!pi.deleteBranch) {
          throw Object.assign(new Error("Session tree is unavailable"), {
            reasonCode: "fault.command.sessionTreeUnsupported",
          });
        }
        pi.deleteBranch(entryId);
        return pi.readTree?.() ?? [];
      },
      navigateTree: async (targetId, options) => {
        assertBranchSummaryIdle(projector);
        let entryId = targetId;
        // 冷恢复的行 id 是 Pi entry。实时行 id 是 row:N，得用原文对上树节点。
        if (pi.hasEntry && !pi.hasEntry(targetId)) {
          const row = projector
            .getSnapshot()
            .rows.window.find((item) => item.entityId === targetId);
          const text = row && "text" in row && typeof row.text === "string" ? row.text : "";
          const role =
            row?.kind === "userInput"
              ? "user"
              : row?.kind === "assistantText"
                ? "assistant"
                : undefined;
          // 实时行的 entityId 是 message.id，不是树节点 id。先按消息 id 对上 entry，对不上再用原文。
          entryId =
            pi.resolveEntry?.(targetId, {
              ...(text ? { text } : {}),
              ...(role ? { role } : {}),
            }) ||
            (text && role !== "assistant" && pi.matchUserEntry?.(text)) ||
            "";
          if (!entryId) throw new Error(`Entry ${targetId} not found`);
        }
        if (pi.isStreaming) await pi.abort();
        const summarize = options?.summarize === true;
        if (summarize) {
          projector.releaseStop();
          summarizingBranch = true;
          emit(projector.noteBranchSummary(true));
        }
        try {
          const result = await pi.navigateTree?.(
            entryId,
            summarize
              ? {
                  summarize: true,
                  ...(options?.customInstructions
                    ? { customInstructions: options.customInstructions }
                    : {}),
                }
              : undefined,
          );
          if (result?.cancelled) return { cancelled: true };
          // 总结写在新叶子上。只截断旧行会把摘要丢掉。
          // 不带总结时同样整份重放：截断只删行，而会话累计量（token、轮次、
          // 工具耗时）是从事件流累加出来的，不从行上反推——不重放就会留着
          // 被回退掉的那条分支的数字。
          if (pi.contextEvents) emit(projector.reload(pi.contextEvents()));
          else emit(projector.truncateFrom(targetId));
          // 先收起「正在总结」，再补正文。反过来会把刚补上的摘要一起裁掉。
          if (summarize) emit(projector.noteBranchSummary(false));
          const summaryText = result?.summaryEntry?.summary?.trim() ?? "";
          const alreadyShown = projector
            .getSnapshot()
            .rows.window.some(
              (row) =>
                row.kind === "timelineMarker" &&
                row.marker.type === "branchSummary" &&
                row.marker.summary === summaryText,
            );
          if (summaryText && !alreadyShown) emit(projector.appendBranchSummary(summaryText));
          if (result?.historyCommitted) publishHistoryCommit();
          return { cancelled: false };
        } finally {
          if (summarize) {
            summarizingBranch = false;
            emit(projector.noteBranchSummary(false));
          }
        }
      },
      setFeedback: (entityId, feedback) => {
        emit(projector.setFeedback(entityId, feedback));
      },
      markTurnFilesReverted: (turnId) => {
        emit(projector.markTurnFilesReverted(turnId));
      },
      publishUi: () => {
        const snap = ui.snapshot();
        emit(projector.replaceInteractions(snap.pending));
        emit(projector.replaceWidgets(snap.widgets));
        emit(projector.replaceStatuses(snap.statuses));
      },
      dismissExtensionNotice: (noticeId) => {
        const current = projector.getSnapshot().extensionNotice;
        if (!current || current.id !== noticeId) return false;
        emit(projector.setExtensionNotice(null));
        // 镜像跟快照一起清：已经收起的那段不再参与累积，命令还在跑时之后的 notify
        // 另开一个新弹窗。不清就是两处事实不一致，以后谁把读点挪出命令运行期，旧回执就会复活。
        extensionRuntime.noticeId = "";
        extensionRuntime.noticeText = "";
        return true;
      },
      sessionAllows: sessionAllowed,
      applyAccessFrom: (source) => {
        for (const name of source.sessionAllows) sessionAllowed.add(name);
        const mode = source.projector.getSnapshot().config.mode;
        if (mode) setCollaborationMode(mode);
      },
      setCollaborationMode,
      isUiDesignMode: () => pi.isUiDesignMode?.() ?? false,
      setUiDesignMode: applyUiDesignMode,
      getPluginSessionMode: () => (activePluginMode ? { ...activePluginMode } : null),
      isPluginSessionModeExclusive: () => Boolean(activePluginMode && activePluginModeExclusive),
      setPluginSessionMode,
      requestConfirm: async (toolName, reason, args) => {
        if (sessionAllowed.has(toolName)) return true;
        const id = `perm:${randomUUID()}`;
        const waiting = ui.wait(id);
        const next = ui.askPermission({
          id,
          toolName,
          summary: reason,
          detail: args,
        });
        emit(projector.replaceInteractions(next.pending));
        const response = await waiting;
        emit(projector.replaceInteractions(ui.snapshot().pending));
        const allowed = permissionAllowed(response);
        if (allowed && "value" in response && response.value === "allowAlways") {
          sessionAllowed.add(toolName);
        }
        return allowed;
      },
      dispose: () => {
        if (disposing) return disposing;
        meta.nativeTools.lifetime.abort();
        unbindGuiController?.();
        emit(projector.settleAllReviewHolds());
        hosted.capabilities?.dispose();
        // 会话真正关闭时才归还该会话的原生插件作用域租约（进程退出由 Host 统一收尾）。
        this.nativePluginScopeReleases.get(hosted)?.();
        this.nativePluginScopeReleases.delete(hosted);
        this.pluginModeRevokers.delete(hosted);
        goal.dispose();
        memoryExtractionController?.abort();
        flushPendingTitleName();
        titleGate.close();
        if (contextTimer) clearTimeout(contextTimer);
        if (subagentUsageTimer !== undefined) clearTimeout(subagentUsageTimer);
        history.dispose();
        stopHistoryWatch();
        unsubscribeLiveSubagents();
        historyCommitListeners.clear();
        unsubscribePersisted();
        unsubscribe();
        unregisterBrowser();
        // 常驻回收只关 runtime，不删 jsonl。注册表必须同步摘掉：留着已关掉的实例，下次 create 会直接复用它，不再读文件。
        // MCP 子进程在 pi.dispose() 里异步关，不能挡住这次摘除。
        this.sessions.delete(meta.sessionId);
        this.toolChecks.delete(meta.sessionId);
        this.children.delete(meta.sessionId);
        for (const ids of this.children.values()) ids.delete(meta.sessionId);
        disposing = Promise.resolve(pi.dispose());
        return disposing;
      },
      hydrateHistory: (content) => {
        const live = hasLiveSubagent(meta.sessionId);
        lastHistory = content;
        const parseStarted = performance.now();
        const parsed = readPiJsonl(content, { settle: !live });
        const parseMs = elapsedMs(parseStarted);
        const replayStarted = performance.now();
        const deltas = projector.replay(parsed.events);
        const replayMs = elapsedMs(replayStarted);
        emit(deltas);
        applyStoredTitle(parsed.summary);
        void history.refresh();
        if (live) startHistoryWatch();
        return { parseMs, replayMs, eventCount: parsed.events.length };
      },
      reloadHistory: (content) => {
        const live = hasLiveSubagent(meta.sessionId);
        lastHistory = content;
        const parsed = readPiJsonl(content, { settle: !live });
        emit(projector.reload(parsed.events));
        subagentKey = "";
        publishSubagents();
        void history.refresh();
        applyStoredTitle(parsed.summary);
        if (live) startHistoryWatch();
      },
      onDeltas: (listener) => {
        deltaListeners.add(listener);
        if (pendingDeltas.length > 0) {
          listener(pendingDeltas.splice(0, pendingDeltas.length));
        }
        return () => {
          deltaListeners.delete(listener);
        };
      },
      onHistoryCommit: (listener) => {
        historyCommitListeners.add(listener);
        return () => {
          historyCommitListeners.delete(listener);
        };
      },
      onNotify: (listener) => {
        notifyListeners.add(listener);
        return () => {
          notifyListeners.delete(listener);
        };
      },
    };
    this.pluginModeRevokers.set(hosted, (pluginId) => {
      emit(projector.settleReviewHoldsForPlugin(pluginId));
      if (activePluginMode?.pluginId === pluginId) {
        clearPluginSessionModeSync();
      }
    });
    return hosted;
  }
}
