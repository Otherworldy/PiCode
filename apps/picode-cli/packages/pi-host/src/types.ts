import type { BackgroundBashOutputResult } from "@picode/shared";
import type {
  SessionUsageState,
  BackgroundWorkSummary,
  UserInputQuestionPayload,
} from "@picode/shared/picode-protocol-v4";
import type { PiContextUsage } from "./context-breakdown.js";
import type { ToolPermissionCheck } from "./permission-gate.js";

export type PiThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export type PiAssistantDelta =
  | { type: "text_start"; contentIndex: number }
  | { type: "text_delta"; contentIndex: number; delta: string }
  | { type: "text_end"; contentIndex: number; content?: string }
  | { type: "thinking_start"; contentIndex: number }
  | { type: "thinking_delta"; contentIndex: number; delta: string }
  | { type: "thinking_end"; contentIndex: number; content?: string }
  | { type: "toolcall_start"; contentIndex: number; id?: string; toolName?: string }
  | { type: "toolcall_delta"; contentIndex: number; delta: string; id?: string; toolName?: string }
  | {
      type: "toolcall_end";
      contentIndex: number;
      toolCall?: { id: string; name: string; arguments?: unknown };
    };

export type PiToolResult = {
  content?: Array<{ type?: string; text?: string }>;
  details?: Record<string, unknown>;
};

/**
 * Pi `Usage` 的字段子集。`input` 是未缓存输入，与 `cacheRead` / `cacheWrite`
 * 互不相交，三类相加才是 prompt 总量。
 */
export type PiMessageUsage = {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  reasoning?: number;
  totalTokens?: number;
};

export interface PiInputIdentity {
  sourceCommandId: string;
  clientId: string;
  /** 仅在运行中轮次已消费过用户消息后再次消费中途引导输入时为 true；新开轮不带此标志。 */
  guided?: true;
  conversationInputIntent?: import("@picode/shared/picode-protocol-v4").ConversationInputIntent;
  pluginReferences?: import("@picode/shared").PluginContextReference[];
  attachments?: import("@picode/shared/picode-protocol-v4").AttachmentRef[];
}

export type PiPersistedMessage = {
  role: string;
  entryId: string;
  picodeInput?: PiInputIdentity;
  toolCallIds?: readonly string[];
};

export interface PiPromptOptions {
  images?: Array<{ type: "image"; data: string; mimeType: string }>;
  streamingBehavior?: "steer";
  picodeInput?: PiInputIdentity;
}

export type PiPromptResult = boolean | "handled" | "queued";

export type PiHostEvent =
  | { type: "agent_start"; at?: number }
  | { type: "model_request_started"; providerId: string; modelId: string; thinkingLevel?: string }
  | { type: "agent_end"; willRetry?: boolean }
  | {
      type: "auto_retry_start";
      attempt: number;
      maxAttempts: number;
      delayMs: number;
      errorMessage: string;
    }
  | { type: "auto_retry_end"; success: boolean; attempt: number; finalError?: string }
  | { type: "agent_settled"; at?: number }
  | {
      type: "message_start";
      at?: number;
      message: {
        role: string;
        content?: unknown;
        id?: string;
        /** Host 原命令身份随实际 SDK 用户消息走，不按正文或事件顺序对账。 */
        picodeInput?: PiInputIdentity;
        /** 请求开始时刻，Pi 的 `AssistantMessage.timestamp`（ms）。 */
        timestamp?: number;
        /** `role: "custom"` 的来源标识（`pi.sendMessage` 的 customType）。 */
        customType?: string;
        /** `role: "custom"` 是否上屏；`false` 只进上下文。 */
        display?: boolean;
        /** `role: "custom"` 的结构化事实（`pi.sendMessage` 的 details）。 */
        details?: unknown;
      };
    }
  | {
      type: "message_end";
      at?: number;
      message: {
        role: string;
        content?: unknown;
        id?: string;
        stopReason?: string;
        errorMessage?: string;
        /** 这一跳的 token 用量。legacy 消息可能缺。 */
        usage?: PiMessageUsage;
        /** 请求开始时刻，Pi 的 `AssistantMessage.timestamp`（ms）。 */
        timestamp?: number;
        /** 请求到响应的单调钟耗时。legacy 消息和 deferred 结果缺。 */
        durationMs?: number;
        /** JSONL 原始耗时，与 aggregate 兼容回退值分开。 */
        recordedDurationMs?: number;
        provider?: string;
        model?: string;
      };
    }
  | { type: "message_update"; assistantMessageEvent: PiAssistantDelta }
  | {
      type: "tool_execution_start";
      at?: number;
      toolCallId: string;
      toolName: string;
      args?: unknown;
      workId?: string;
    }
  | {
      type: "tool_execution_update";
      toolCallId: string;
      toolName: string;
      partialResult?: PiToolResult;
    }
  | {
      type: "tool_execution_end";
      at?: number;
      toolCallId: string;
      toolName: string;
      result?: PiToolResult;
      isError?: boolean;
      askQuestions?: UserInputQuestionPayload[];
      workId?: string;
    }
  | { type:"tool_interaction_accepted"; toolCallId:string; summary:import("@picode/shared/picode-protocol-v4").InteractionSummary }
  | { type: "context_usage_changed" }
  | { type: "compaction_start"; reason?: string }
  | {
      type: "compaction_end";
      reason?: string;
      aborted?: boolean;
      errorMessage?: string;
      result?: { summary?: string; tokensBefore?: number; estimatedTokensAfter?: number };
    }
  | { type: "branch_summary"; summary: string }
  | { type: "extension_output"; command: string; text: string; at?: number }
  | { type: "extension_error"; extensionPath?: string; error: string }
  | PiExtensionUiEvent;

export type PiExtensionUiEvent = {
  type: "extension_ui_request";
  id: string;
  method:
    | "select"
    | "confirm"
    | "input"
    | "editor"
    | "ask"
    | "notify"
    | "setStatus"
    | "setWidget"
    | "setTitle"
    | "set_editor_text"
    | "custom";
  title?: string;
  message?: string;
  options?: string[];
  /** ask-me 的结构化问卷。问题和选项分开，不把示意拼进 title。 */
  questions?: HostAskQuestion[];
  /** Host-bound only; not accepted from the plugin process. */
  toolCallId?: string;
  placeholder?: string;
  prefill?: string;
  timeout?: number;
  notifyType?: "info" | "warning" | "error";
  statusKey?: string;
  statusText?: string;
  widgetKey?: string;
  widgetLines?: string[];
  widgetPlacement?: "aboveEditor" | "belowEditor";
  text?: string;
  pluginId?: string;
  view?: string;
  state?: unknown;
};

export type HostAskQuestion = {
  question: string;
  header?: string;
  multiSelect?: boolean;
  options: Array<{ label: string; description?: string; preview?: string }>;
};

export type HostAskAnswer = {
  question: string;
  answer: string;
  custom: boolean;
  selected?: string[];
  preview?: string;
};

export type PiExtensionUiResponse =
  | { id: string; cancelled: true }
  | { id: string; confirmed: boolean }
  | { id: string; value: string; content?: Record<string, unknown> }
  | { id: string; content: Record<string, unknown> };

export interface PiSlashCommandView {
  name: string;
  description: string;
  inputHint: string;
  source: "builtin" | "custom" | "extension";
}

export interface PiSkillView {
  name: string;
  description: string;
  path: string;
  scope: "user" | "project" | "temporary";
  origin: "package" | "top-level";
  packageName?: string;
}

export type PiSessionTreeNode = {
  id: string;
  parentId: string | null;
  role: "user" | "assistant" | "tool" | "summary" | "compaction" | "other";
  preview: string;
  label?: string;
  depth: number;
  active: boolean;
  leaf: boolean;
};

export type SessionResumeRequest = {
  entryId: string;
  text?: string;
  role?: "user" | "assistant" | "tool";
  summarize: boolean;
  customInstructions?: string;
  label?: string;
};

export type SessionResumeResult = {
  cancelled: boolean;
  editorText?: string;
  tree: PiSessionTreeNode[];
};

export interface PiSessionPort {
  /** 会话级 MCP 连接复用：宿主在 Pi 已建立的连接上请求资源/工具，不新起服务。 */
  readonly mcpTaps?: import("./mcp-connection-tap.js").McpTapRegistry;
  readonly sessionId: string;
  readonly sessionFile?: string;
  readonly isStreaming: boolean;
  /** 压缩、重试或轮次还没结束。缺省时按 !isStreaming。 */
  readonly isIdle?: boolean;
  readonly currentModel?: { providerId: string; modelId: string };
  /** Pi 当前思考档位；恢复会话时投影要按它对齐，不能用默认值。 */
  readonly thinkingLevel?: string;
  /** 当前模型支持的档位（thinkingLevelMap）。缺席时投影保留默认列表。 */
  thoughtLevels?(): string[];
  listModels?(): Array<{ providerId: string; modelId: string; name?: string }>;
  /** 这个会话里 Pi 已经加载的技能，含用户目录、项目目录和包技能。 */
  listSkills?(): PiSkillView[];
  /** Pi 自动补全那份斜杠命令：内置、提示词、扩展命令、skill: 。 */
  listSlashCommands?(): PiSlashCommandView[];
  /** 重载当前 SDK 资源；失败后禁止输入，成功重试后恢复。 */
  reloadResources?(): Promise<void>;
  prompt(text: string, options?: PiPromptOptions): Promise<PiPromptResult>;
  /** 扩展命令的 notify 原文。只进会话文件，不进模型上下文。 */
  recordExtensionOutput?(command: string, text: string): void;
  waitTurn?(): Promise<void>;
  steer(
    text: string,
    images?: Array<{ type: "image"; data: string; mimeType: string }>,
  ): Promise<void>;
  followUp(
    text: string,
    images?: Array<{ type: "image"; data: string; mimeType: string }>,
  ): Promise<void>;
  /** 同步撤回仍在 SDK 队列中的精确输入；已被 SDK 取走时返回 false。 */
  cancelSteering?(input: Pick<PiInputIdentity, "sourceCommandId" | "clientId">): boolean;
  abort(): Promise<void>;
  /** 宿主激活纯声明式插件模式时同步静态 `promptSection`（关闭传 undefined）。 */
  setPluginModePromptSection?(section: string | undefined): void;
  /** 模型失败后从当前上下文接着跑。命令在 agent_start 后返回。 */
  continueAfterError?(): Promise<void>;
  compact(): Promise<void>;
  /** Pi `getContextUsage()`，外加按来源拆开的估算。 */
  contextUsage?(): PiContextUsage | null;
  compactionModel?(): SessionUsageState["compactionModel"];
  readonly isCompacting?: boolean;
  abortBranchSummary?(): void;
  /** 裁切前记下将被丢掉的路径。没有可总结的内容时不返回。 */
  captureAbandonedBranch?(request: {
    entryId: string;
    text?: string;
    role?: "user" | "assistant" | "tool";
  }): { entries: readonly unknown[] } | undefined;
  /** 当前叶子已经是新分支之后，再把丢掉的路径写成摘要。 */
  summarizeAbandonedBranch?(
    captured: { entries: readonly unknown[] },
    options?: { customInstructions?: string; label?: string },
  ): Promise<{ cancelled: boolean; summary?: string; historyCommitted?: boolean }>;
  navigateTree?(
    targetId: string,
    options?: {
      summarize?: boolean;
      customInstructions?: string;
      replaceInstructions?: boolean;
      label?: string;
    },
  ): Promise<{
    editorText?: string;
    cancelled?: boolean;
    aborted?: boolean;
    summaryEntry?: { summary?: string };
    historyCommitted?: boolean;
  } | void>;
  readTree?(): PiSessionTreeNode[];
  labelEntry?(id: string, label?: string): void;
  deleteBranch?(entryId: string): void;
  contextEvents?(): PiHostEvent[];
  /** 从工具调用分叉后，裁掉同一条助手消息里这个工具之后的内容。 */
  trimAssistantAtToolCall?(toolCallId: string): boolean | void;
  resolveEntry?(
    id: string,
    hint?: { text?: string; role?: "user" | "assistant" | "tool" },
  ): string | undefined;
  /** Pi `createBranchedSession`：新文件只含到该节点的路径。 */
  branchFrom?(entryId: string): { sessionId: string; sessionFile: string };
  hasEntry?(id: string): boolean;
  /** 画面行 id 不是树节点时，用用户原文找回 Pi entry。 */
  matchUserEntry?(text: string): string | undefined;
  readonly pluginModelConfiguration?: string;
  setModel?(provider: string, modelId: string, thought?: string, pluginConfiguration?: string): Promise<boolean | void>;
  setFastMode?(enabled: boolean): void;
  isFastModeRejected?(provider: string, model: string): boolean;
  onFastModeRejected?(listener: () => void): () => void;
  setThinkingLevel?(level: PiThinkingLevel): void;
  setSteeringMode?(mode: "all" | "one-at-a-time"): void;
  setFollowUpMode?(mode: "all" | "one-at-a-time"): void;
  readonly sessionName?: string;
  setSessionName?(name: string): Promise<void> | void;
  bindUi?(ui: unknown): Promise<void>;
  subscribe(listener: (event: PiHostEvent) => void): () => void;
  /**
   * 消息写进会话树之后通知。entryId 是持久树节点；用户消息还携带原命令身份。
   */
  notePersistedMessage?(listener: (notice: PiPersistedMessage) => void): () => void;
  /** 先等 session_shutdown 关掉 MCP 子进程，再拆 Pi session。重复调用等同一次关闭。 */
  dispose(): void | Promise<void>;
}

export interface CreatePiSessionInput {
  sessionId: string;
  subagentOwner?: import("./live-subagents.js").LiveSubagentOwner;
  cwd: string;
  workspacePath?: string;
  workspaceIdentity?: string;
  sessionFile: string;
  parentSessionId?: string;
  /** 子会话不挂 codemode、tool_search、MCP。对话分叉即使有 parentSessionId 也不要设。 */
  omitHostExtensions?: boolean;
  loadExtensions: boolean;
  checkPermission?: ToolPermissionCheck;
  bindToolInteraction?: (input:Omit<import("./tool-interaction-calls.js").ToolInteractionBinding, "workspaceKey"|"sessionId">)=>import("./tool-interaction-calls.js").BoundToolInteraction|undefined;
  runNativePluginTool?: (
    binding: import("@picode/contracts").NativePluginToolBinding,
    args: unknown,
    toolCallId: string,
    signal?: AbortSignal,
    onAskPublished?: (questions: UserInputQuestionPayload[]) => void,
  ) => Promise<string>;
  /** 汇报本会话实际由宿主 `picode-native-plugin-tools` 成功注册的原生插件工具绑定（含重载后刷新）。 */
  onNativePluginToolsRegistered?: (
    tools: readonly import("@picode/contracts").NativePluginToolBinding[],
  ) => void;
}

export type CreatePiSession = (input: CreatePiSessionInput) => Promise<PiSessionPort>;

export function asPiEvent(event: unknown): PiHostEvent | null {
  if (!event || typeof event !== "object" || !("type" in event)) return null;
  const mapped = event as PiHostEvent;
  if (mapped.type !== "message_update") return mapped;
  const delta = mapped.assistantMessageEvent;
  if (!delta || (delta.type !== "toolcall_start" && delta.type !== "toolcall_delta")) return mapped;
  // Pi 工具身份在 partial 当前块里，不能只断言成顶层字段，否则恢复输出仍挂着重试提示。
  const partial = (delta as { partial?: { content?: unknown[] } }).partial;
  const tool = Array.isArray(partial?.content)
    ? (partial.content[delta.contentIndex] as Record<string, unknown> | undefined)
    : undefined;
  if (!tool || tool.type !== "toolCall") return mapped;
  return {
    ...mapped,
    assistantMessageEvent: {
      ...delta,
      id: delta.id || (typeof tool.id === "string" ? tool.id : undefined),
      toolName: delta.toolName || (typeof tool.name === "string" ? tool.name : undefined),
    },
  };
}

/** 上下文环跟着 Pi getContextUsage。流式合并，整轮结束才推就晚了。 */
export function contextUsagePublish(event: PiHostEvent): "now" | "soon" | "no" {
  if (event.type === "message_update") return "soon";
  if (
    event.type === "message_end" ||
    event.type === "tool_execution_end" ||
    event.type === "compaction_end" ||
    event.type === "context_usage_changed" ||
    (event.type === "agent_end" && !event.willRetry)
  ) {
    return "now";
  }
  return "no";
}
