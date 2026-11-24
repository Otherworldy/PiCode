import { CONTRIBUTION_ID_PATTERN } from "../validation.js";

/**
 * 原生 UI 贡献 `runner` 与 Host 之间的独立版本化帧协议（v1）。
 *
 * 与既有 `ask`／`status` 工具协议（`docs/specs/picode-native-plugin-host-api.md` 的
 * `version: 1` 一次性调用）严格分开：runner 是宿主按需启动的长活子进程，一次启动内
 * 处理多个已声明动作与订阅。共享的只有「插件根内 `.mjs` 入口 + stdin/stdout JSONL +
 * 入口导出 `main()`」这个形态，帧语义不复用。
 *
 * 身份边界：
 * - 两个方向都按字段白名单拒绝自报插件、作用域与附件。
 * - `hostRead` 只能选择在途动作已声明且由 Host 授权的能力，不得扩大作用域。
 * - 设置事件帧（`hostSettingsEvent`/`hostSettingsEventAck`）只搬运 Host 订阅 id、序号与
 *   不透明的 payload；`payload` 语义由 `@picode/shared` 的 `pluginHostPreferencesEventSchema`
 *   决定，帧层不解释，也不因此授予任何读取权限。
 * - 工作区变更帧（`hostWorkspaceChangesEvent`/`hostWorkspaceChangesEventAck`）只有一格序号：
 *   帧层就要求严格的 `{ revision }`，没有路径、内容或工作区标识。
 */

export const PLUGIN_UI_RUNNER_PROTOCOL_VERSION = 1;

/** 帧与队列的硬上限。宿主按这些值拒绝，作者侧不能假定可以超出。 */
export const PLUGIN_UI_RUNNER_LIMITS = {
  /** 单帧字节上限（不含换行）。超过就立即中止，不等下一个换行。 */
  maxFrameBytes: 1_048_576,
  /** 单次动作输入的 JSON 字节上限。 */
  maxInputBytes: 65_536,
  /** 同一 runner 内同时在途的动作调用数。 */
  maxPendingCalls: 32,
  maxPendingHostReads: 2,
  maxHostReadsPerCall: 16,
  /** 同一 runner 内同时存在的订阅数（按事件 ID 计；共享租约只算一次）。 */
  maxSubscriptions: 16,
  /** 单个订阅积压的事件上限：消费者慢时丢最旧的中间态，并用 `sequence` 暴露断档。 */
  maxPendingEvents: 64,
  /** 子进程帧率上限（帧/秒）：失控 runner 不能把宿主拖住。 */
  maxFramesPerSecond: 1_000,
  /** `error.message` 的字符上限。 */
  maxErrorMessageChars: 2_000,
} as const;

/** 帧 id 由 Host 生成，runner 只回填同一个 id。 */
const FRAME_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;
const ERROR_CODE_PATTERN = /^[a-z0-9][a-z0-9_]{0,63}$/;

export function isPluginUiRunnerFrameId(value: unknown): value is string {
  return typeof value === "string" && FRAME_ID_PATTERN.test(value);
}

/** 事件 ID 与清单贡献 ID 同一套字符集（`session.status.changed`）。 */
export function isPluginUiRunnerEventId(value: unknown): value is string {
  return typeof value === "string" && CONTRIBUTION_ID_PATTERN.test(value);
}

/** Host→runner：调用一个清单声明的动作。`input` 语义由对应能力的 schema 发布。 */
export interface PluginUiRunnerCallFrame {
  type: "call";
  version: typeof PLUGIN_UI_RUNNER_PROTOCOL_VERSION;
  id: string;
  action: string;
  hostRead?: true;
  input?: unknown;
}

/** Host→runner：取消在途调用。已完成的调用收到取消帧视为无操作。 */
export interface PluginUiRunnerCancelFrame {
  type: "cancel";
  version: typeof PLUGIN_UI_RUNNER_PROTOCOL_VERSION;
  id: string;
}

/** Host→runner：按清单声明的订阅开启事件流。 */
export interface PluginUiRunnerSubscribeFrame {
  type: "subscribe";
  version: typeof PLUGIN_UI_RUNNER_PROTOCOL_VERSION;
  id: string;
  event: string;
}

/** Host→runner：最后一个租约释放，结束该订阅关联的工作。 */
export interface PluginUiRunnerUnsubscribeFrame {
  type: "unsubscribe";
  version: typeof PLUGIN_UI_RUNNER_PROTOCOL_VERSION;
  id: string;
}

/** Host→runner：宿主主动停进程；之后不再有合法帧。 */
export interface PluginUiRunnerShutdownFrame {
  type: "shutdown";
  version: typeof PLUGIN_UI_RUNNER_PROTOCOL_VERSION;
}

export type PluginUiRunnerHostFrame =
  | PluginUiRunnerCallFrame
  | PluginUiRunnerCancelFrame
  | PluginUiRunnerSubscribeFrame
  | PluginUiRunnerUnsubscribeFrame
  | PluginUiRunnerHostReadResultFrame
  | PluginUiRunnerHostSettingsEventFrame
  | PluginUiRunnerHostWorkspaceChangesEventFrame
  | PluginUiRunnerShutdownFrame;

/**
 * Host→runner：`app.settings.changed` 通知。
 *
 * `id` 是 Host 订阅 id，`sequence` 连续递增，只用于 ACK；设置修订断档看 `payload.revision`。
 * 本层只检查 `payload` 可编码。Host 发送前校验公开载荷，插件应按公开载荷契约消费。
 */
export interface PluginUiRunnerHostSettingsEventFrame {
  type: "hostSettingsEvent";
  version: typeof PLUGIN_UI_RUNNER_PROTOCOL_VERSION;
  id: string;
  sequence: number;
  payload: unknown;
}

export interface PluginUiRunnerHostReadResultFrame {
  type: "hostReadResult";
  version: typeof PLUGIN_UI_RUNNER_PROTOCOL_VERSION;
  id: string;
  sequence: number;
  status: "ok" | "denied" | "unavailable";
  output?: unknown;
}

/**
 * `hostWorkspaceChangesEvent` 的载荷：帧层就定死形状，只有这一格序号。
 *
 * 它不是快照水位：收到就代表「这个工作区变过」，插件自行重读有界视图。帧里没有路径、
 * 文件名、内容或工作区标识，所以也没有可扩张的字段空间。
 */
export interface PluginUiRunnerWorkspaceChangesPayload {
  revision: number;
}

/**
 * Host→runner：`workspace.changed` 通知。
 *
 * `id` 是 Host 租约 id，`sequence` 只用于 ACK；`payload.revision` 是该租约观察到的失效序号。
 */
export interface PluginUiRunnerHostWorkspaceChangesEventFrame {
  type: "hostWorkspaceChangesEvent";
  version: typeof PLUGIN_UI_RUNNER_PROTOCOL_VERSION;
  id: string;
  sequence: number;
  payload: PluginUiRunnerWorkspaceChangesPayload;
}

/**
 * runner→Host：入口已加载、`main()` 已就绪，可以接收动作与订阅。
 *
 * 两个可选通告各自独立，均只认字面量 `true`：
 * - `hostSettingsEvents`：该 runner 能解析 `hostSettingsEvent` 并回 `hostSettingsEventAck`；
 * - `hostWorkspaceChangesEvents`：该 runner 能解析 `hostWorkspaceChangesEvent` 并回
 *   `hostWorkspaceChangesEventAck`。
 * 缺席即旧 peer，Host 不得向其发送对应帧；两个字段可以同时出现。
 */
export interface PluginUiRunnerReadyFrame {
  type: "ready";
  version: typeof PLUGIN_UI_RUNNER_PROTOCOL_VERSION;
  hostSettingsEvents?: true;
  hostWorkspaceChangesEvents?: true;
}

/** runner→Host：动作结果。`output` 由能力的输出 schema 解释。 */
export interface PluginUiRunnerResultFrame {
  type: "result";
  version: typeof PLUGIN_UI_RUNNER_PROTOCOL_VERSION;
  id: string;
  output?: unknown;
}

/** runner→Host：动作失败。`code` 是插件自己的稳定错误码，不得承载正文或凭据。 */
export interface PluginUiRunnerErrorFrame {
  type: "error";
  version: typeof PLUGIN_UI_RUNNER_PROTOCOL_VERSION;
  id: string;
  code: string;
  message: string;
  retryable?: boolean;
}

/** runner→Host：订阅事件。`sequence` 在单个订阅帧 id 内严格递增。 */
export interface PluginUiRunnerEventFrame {
  type: "event";
  version: typeof PLUGIN_UI_RUNNER_PROTOCOL_VERSION;
  id: string;
  sequence: number;
  payload?: unknown;
}

export type PluginUiRunnerChildFrame =
  | PluginUiRunnerReadyFrame
  | PluginUiRunnerResultFrame
  | PluginUiRunnerErrorFrame
  | PluginUiRunnerHostReadFrame
  | PluginUiRunnerEventFrame;

export interface PluginUiRunnerHostReadFrame {
  type: "hostRead";
  version: typeof PLUGIN_UI_RUNNER_PROTOCOL_VERSION;
  id: string;
  sequence: number;
  capability: string;
  input?: unknown;
}

/**
 * runner→Host：订阅回执。只回填 Host 发出的 `(id, sequence)`，不携带 payload、
 * 不透传插件身份或作用域，也不声明「已持久化」以外的任何事实。
 */
export interface PluginUiRunnerHostSettingsEventAckFrame {
  type: "hostSettingsEventAck";
  version: typeof PLUGIN_UI_RUNNER_PROTOCOL_VERSION;
  id: string;
  sequence: number;
}

/**
 * runner→Host：工作区变更回执。只回填 Host 发出的 `(id, sequence)`，没有 payload，
 * 也不透传插件身份、作用域或「已应用」之类的自报声明。
 */
export interface PluginUiRunnerHostWorkspaceChangesEventAckFrame {
  type: "hostWorkspaceChangesEventAck";
  version: typeof PLUGIN_UI_RUNNER_PROTOCOL_VERSION;
  id: string;
  sequence: number;
}

export type PluginUiRunnerFrameParse<T> =
  | { frame: T; problem?: undefined }
  | { frame?: undefined; problem: string };

const HOST_FRAME_FIELDS: Readonly<Record<PluginUiRunnerHostFrame["type"], readonly string[]>> = {
  call: ["type", "version", "id", "action", "hostRead", "input"],
  cancel: ["type", "version", "id"],
  hostReadResult: ["type", "version", "id", "sequence", "status", "output"],
  // `payload` 是必填的：设置事件没有正文就没有可交付的事实，不能靠省略字段表达空变更。
  hostSettingsEvent: ["type", "version", "id", "sequence", "payload"],
  hostWorkspaceChangesEvent: ["type", "version", "id", "sequence", "payload"],
  shutdown: ["type", "version"],
  subscribe: ["type", "version", "id", "event"],
  unsubscribe: ["type", "version", "id"],
};

const CHILD_FRAME_FIELDS: Readonly<Record<PluginUiRunnerChildFrame["type"], readonly string[]>> = {
  error: ["type", "version", "id", "code", "message", "retryable"],
  event: ["type", "version", "id", "sequence", "payload"],
  hostRead: ["type", "version", "id", "sequence", "capability", "input"],
  // 两个可选通告都缺席是旧 peer 的正常形态，Host 因此不得发送对应事件帧。
  ready: ["type", "version", "hostSettingsEvents", "hostWorkspaceChangesEvents"],
  result: ["type", "version", "id", "output"],
};

const HOST_SETTINGS_EVENT_ACK_FIELDS: readonly string[] = ["type", "version", "id", "sequence"];

const HOST_WORKSPACE_CHANGES_EVENT_ACK_FIELDS: readonly string[] = [
  "type",
  "version",
  "id",
  "sequence",
];

const WORKSPACE_CHANGES_EVENT_PAYLOAD_FIELDS: readonly string[] = ["revision"];

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 白名单校验：自报主体、作用域或能力的字段一律不存在于协议里，出现即判错。 */
function unknownFieldProblem(
  value: Record<string, unknown>,
  allowed: readonly string[],
): string | undefined {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) return `frame has unknown field ${JSON.stringify(key)}`;
  }
  return undefined;
}

function versionProblem(value: unknown): string | undefined {
  return value === PLUGIN_UI_RUNNER_PROTOCOL_VERSION
    ? undefined
    : `unsupported protocol version ${JSON.stringify(value)}`;
}

function isSequence(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

/**
 * 帧层只保证 payload 能被 JSON 编码：`undefined`、函数、`BigInt`、循环引用都不能上线，
 * 否则 Host 写帧时才发现无法序列化。具体字段由 `@picode/shared` 的 schema 校验。
 */
function jsonPayloadProblem(value: unknown): string | undefined {
  try {
    return JSON.stringify(value) === undefined
      ? "hostSettingsEvent payload must be JSON encodable"
      : undefined;
  } catch {
    return "hostSettingsEvent payload must be JSON encodable";
  }
}

/**
 * 工作区变更载荷在帧层就定死：只允许 `{ revision }`，值是正安全整数。
 *
 * 多一个键就是多重语义：路径、文件名、列表都可能从那里漂进来，而这条通道只回答「变过」。
 */
function parseWorkspaceChangesPayload(
  value: unknown,
): PluginUiRunnerFrameParse<PluginUiRunnerWorkspaceChangesPayload> {
  if (!record(value)) {
    return { problem: "hostWorkspaceChangesEvent payload must be an object" };
  }
  const unknown = unknownFieldProblem(value, WORKSPACE_CHANGES_EVENT_PAYLOAD_FIELDS);
  if (unknown) return { problem: `hostWorkspaceChangesEvent payload ${unknown}` };
  if (!Object.hasOwn(value, "revision") || !isSequence(value.revision)) {
    return {
      problem: "hostWorkspaceChangesEvent payload requires a positive safe integer revision",
    };
  }
  return { frame: { revision: value.revision } };
}

/** 作者侧校验 Host 帧：runner 入口用它拒绝宿主以外的输入。 */
export function parsePluginUiRunnerHostFrame(
  raw: unknown,
): PluginUiRunnerFrameParse<PluginUiRunnerHostFrame> {
  if (!record(raw)) return { problem: "frame must be a JSON object" };
  const type = raw.type;
  if (typeof type !== "string" || !Object.hasOwn(HOST_FRAME_FIELDS, type)) {
    return { problem: `unexpected frame type ${JSON.stringify(raw.type)}` };
  }
  const unknown = unknownFieldProblem(
    raw,
    HOST_FRAME_FIELDS[type as PluginUiRunnerHostFrame["type"]],
  );
  if (unknown) return { problem: unknown };
  const version = versionProblem(raw.version);
  if (version) return { problem: version };
  switch (type as PluginUiRunnerHostFrame["type"]) {
    case "hostReadResult": {
      if (!isPluginUiRunnerFrameId(raw.id) || !isSequence(raw.sequence)) {
        return { problem: "hostReadResult frame requires a bounded id and sequence" };
      }
      if (raw.status !== "ok" && raw.status !== "denied" && raw.status !== "unavailable") {
        return { problem: "hostReadResult frame requires a known status" };
      }
      if (raw.status !== "ok" && Object.hasOwn(raw, "output")) {
        return { problem: "hostReadResult failure cannot carry output" };
      }
      return { frame: { type: "hostReadResult", version: PLUGIN_UI_RUNNER_PROTOCOL_VERSION, id: raw.id, sequence: raw.sequence, status: raw.status, ...(Object.hasOwn(raw, "output") ? { output: raw.output } : {}) } };
    }
    case "call": {
      if (!isPluginUiRunnerFrameId(raw.id)) return { problem: "call frame requires a bounded id" };
      if (!isPluginUiRunnerEventId(raw.action)) {
        return { problem: "call frame requires a declared action id" };
      }
      if (Object.hasOwn(raw, "hostRead") && raw.hostRead !== true) {
        return { problem: "call frame hostRead must be true when present" };
      }
      return {
        frame: {
          action: raw.action,
          ...(raw.hostRead === true ? { hostRead: true as const } : {}),
          id: raw.id,
          input: raw.input,
          type: "call",
          version: PLUGIN_UI_RUNNER_PROTOCOL_VERSION,
        },
      };
    }
    case "hostSettingsEvent": {
      if (!isPluginUiRunnerFrameId(raw.id)) {
        return { problem: "hostSettingsEvent frame requires a Host subscription id" };
      }
      if (!isSequence(raw.sequence)) {
        return { problem: "hostSettingsEvent frame requires a positive safe integer sequence" };
      }
      if (!Object.hasOwn(raw, "payload")) {
        return { problem: "hostSettingsEvent frame requires a payload" };
      }
      const payload = jsonPayloadProblem(raw.payload);
      if (payload) return { problem: payload };
      return {
        frame: {
          id: raw.id,
          payload: raw.payload,
          sequence: raw.sequence,
          type: "hostSettingsEvent",
          version: PLUGIN_UI_RUNNER_PROTOCOL_VERSION,
        },
      };
    }
    case "hostWorkspaceChangesEvent": {
      if (!isPluginUiRunnerFrameId(raw.id)) {
        return { problem: "hostWorkspaceChangesEvent frame requires a Host lease id" };
      }
      if (!isSequence(raw.sequence)) {
        return {
          problem: "hostWorkspaceChangesEvent frame requires a positive safe integer sequence",
        };
      }
      if (!Object.hasOwn(raw, "payload")) {
        return { problem: "hostWorkspaceChangesEvent frame requires a payload" };
      }
      const payload = parseWorkspaceChangesPayload(raw.payload);
      if (payload.frame === undefined) {
        return { problem: payload.problem ?? "hostWorkspaceChangesEvent payload is invalid" };
      }
      return {
        frame: {
          id: raw.id,
          payload: payload.frame,
          sequence: raw.sequence,
          type: "hostWorkspaceChangesEvent",
          version: PLUGIN_UI_RUNNER_PROTOCOL_VERSION,
        },
      };
    }
    case "cancel":
    case "unsubscribe": {
      if (!isPluginUiRunnerFrameId(raw.id)) {
        return { problem: `${type} frame requires a bounded id` };
      }
      return type === "cancel"
        ? { frame: { id: raw.id, type: "cancel", version: PLUGIN_UI_RUNNER_PROTOCOL_VERSION } }
        : {
            frame: {
              id: raw.id,
              type: "unsubscribe",
              version: PLUGIN_UI_RUNNER_PROTOCOL_VERSION,
            },
          };
    }
    case "subscribe": {
      if (!isPluginUiRunnerFrameId(raw.id)) {
        return { problem: "subscribe frame requires a bounded id" };
      }
      if (!isPluginUiRunnerEventId(raw.event)) {
        return { problem: "subscribe frame requires a declared event id" };
      }
      return {
        frame: {
          event: raw.event,
          id: raw.id,
          type: "subscribe",
          version: PLUGIN_UI_RUNNER_PROTOCOL_VERSION,
        },
      };
    }
    default:
      return { frame: { type: "shutdown", version: PLUGIN_UI_RUNNER_PROTOCOL_VERSION } };
  }
}

/**
 * Host 侧校验 runner 的订阅回执：字段是精确集合，任何正文或自报身份都判协议错误。
 *
 * 进程分派只对已协商的设置事件通道接纳 ACK；旧帧继续由 `parsePluginUiRunnerChildFrame` 分派。
 */
export function parsePluginUiRunnerHostSettingsEventAckFrame(
  raw: unknown,
): PluginUiRunnerFrameParse<PluginUiRunnerHostSettingsEventAckFrame> {
  if (!record(raw)) return { problem: "frame must be a JSON object" };
  if (raw.type !== "hostSettingsEventAck") {
    return { problem: `unexpected frame type ${JSON.stringify(raw.type)}` };
  }
  const unknown = unknownFieldProblem(raw, HOST_SETTINGS_EVENT_ACK_FIELDS);
  if (unknown) return { problem: unknown };
  const version = versionProblem(raw.version);
  if (version) return { problem: version };
  if (!isPluginUiRunnerFrameId(raw.id)) {
    return { problem: "hostSettingsEventAck frame requires the Host subscription id" };
  }
  if (!Object.hasOwn(raw, "sequence") || !isSequence(raw.sequence)) {
    return { problem: "hostSettingsEventAck frame requires a positive safe integer sequence" };
  }
  return {
    frame: {
      id: raw.id,
      sequence: raw.sequence,
      type: "hostSettingsEventAck",
      version: PLUGIN_UI_RUNNER_PROTOCOL_VERSION,
    },
  };
}

/**
 * Host 侧校验 runner 的工作区变更回执：字段是精确集合，任何正文或自报身份都判协议错误。
 *
 * 进程分派只对已协商的工作区变更通道接纳 ACK；旧帧继续由 `parsePluginUiRunnerChildFrame`
 * 分派。
 */
export function parsePluginUiRunnerHostWorkspaceChangesEventAckFrame(
  raw: unknown,
): PluginUiRunnerFrameParse<PluginUiRunnerHostWorkspaceChangesEventAckFrame> {
  if (!record(raw)) return { problem: "frame must be a JSON object" };
  if (raw.type !== "hostWorkspaceChangesEventAck") {
    return { problem: `unexpected frame type ${JSON.stringify(raw.type)}` };
  }
  const unknown = unknownFieldProblem(raw, HOST_WORKSPACE_CHANGES_EVENT_ACK_FIELDS);
  if (unknown) return { problem: unknown };
  const version = versionProblem(raw.version);
  if (version) return { problem: version };
  if (!isPluginUiRunnerFrameId(raw.id)) {
    return { problem: "hostWorkspaceChangesEventAck frame requires the Host lease id" };
  }
  if (!Object.hasOwn(raw, "sequence") || !isSequence(raw.sequence)) {
    return {
      problem: "hostWorkspaceChangesEventAck frame requires a positive safe integer sequence",
    };
  }
  return {
    frame: {
      id: raw.id,
      sequence: raw.sequence,
      type: "hostWorkspaceChangesEventAck",
      version: PLUGIN_UI_RUNNER_PROTOCOL_VERSION,
    },
  };
}

/** 宿主侧校验 runner 帧：任何越界、错类型或自报身份都判协议错误。 */
export function parsePluginUiRunnerChildFrame(
  raw: unknown,
): PluginUiRunnerFrameParse<PluginUiRunnerChildFrame> {
  if (!record(raw)) return { problem: "frame must be a JSON object" };
  const type = raw.type;
  if (typeof type !== "string" || !Object.hasOwn(CHILD_FRAME_FIELDS, type)) {
    return { problem: `unexpected frame type ${JSON.stringify(raw.type)}` };
  }
  const unknown = unknownFieldProblem(
    raw,
    CHILD_FRAME_FIELDS[type as PluginUiRunnerChildFrame["type"]],
  );
  if (unknown) return { problem: unknown };
  const version = versionProblem(raw.version);
  if (version) return { problem: version };
  switch (type as PluginUiRunnerChildFrame["type"]) {
    case "hostRead": {
      if (!isPluginUiRunnerFrameId(raw.id) || !isSequence(raw.sequence) || !isPluginUiRunnerEventId(raw.capability)) {
        return { problem: "hostRead frame requires a bounded id, sequence and capability" };
      }
      return { frame: { type: "hostRead", version: PLUGIN_UI_RUNNER_PROTOCOL_VERSION, id: raw.id, sequence: raw.sequence, capability: raw.capability, ...(Object.hasOwn(raw, "input") ? { input: raw.input } : {}) } };
    }
    case "ready": {
      // 只有 `true` 表示「这套帧可用」；不支持就不写字段，不用假值表达第二种语义。
      if (Object.hasOwn(raw, "hostSettingsEvents") && raw.hostSettingsEvents !== true) {
        return { problem: "ready frame hostSettingsEvents must be true when present" };
      }
      if (
        Object.hasOwn(raw, "hostWorkspaceChangesEvents") &&
        raw.hostWorkspaceChangesEvents !== true
      ) {
        return { problem: "ready frame hostWorkspaceChangesEvents must be true when present" };
      }
      return {
        frame: {
          ...(raw.hostSettingsEvents === true ? { hostSettingsEvents: true as const } : {}),
          ...(raw.hostWorkspaceChangesEvents === true
            ? { hostWorkspaceChangesEvents: true as const }
            : {}),
          type: "ready",
          version: PLUGIN_UI_RUNNER_PROTOCOL_VERSION,
        },
      };
    }
    case "result": {
      if (!isPluginUiRunnerFrameId(raw.id))
        return { problem: "result frame requires a bounded id" };
      return {
        frame: {
          id: raw.id,
          output: raw.output,
          type: "result",
          version: PLUGIN_UI_RUNNER_PROTOCOL_VERSION,
        },
      };
    }
    case "error": {
      if (!isPluginUiRunnerFrameId(raw.id)) return { problem: "error frame requires a bounded id" };
      if (typeof raw.code !== "string" || !ERROR_CODE_PATTERN.test(raw.code)) {
        return { problem: "error frame requires a bounded lowercase code" };
      }
      if (
        typeof raw.message !== "string" ||
        raw.message.trim().length === 0 ||
        raw.message.length > PLUGIN_UI_RUNNER_LIMITS.maxErrorMessageChars
      ) {
        return { problem: "error frame requires a bounded non-empty message" };
      }
      if (raw.retryable !== undefined && typeof raw.retryable !== "boolean") {
        return { problem: "error frame retryable must be a boolean" };
      }
      return {
        frame: {
          code: raw.code,
          id: raw.id,
          message: raw.message,
          retryable: raw.retryable,
          type: "error",
          version: PLUGIN_UI_RUNNER_PROTOCOL_VERSION,
        },
      };
    }
    default: {
      if (!isPluginUiRunnerFrameId(raw.id)) return { problem: "event frame requires a bounded id" };
      if (!isSequence(raw.sequence)) {
        return { problem: "event frame requires a monotonic positive integer sequence" };
      }
      return {
        frame: {
          id: raw.id,
          payload: raw.payload,
          sequence: raw.sequence,
          type: "event",
          version: PLUGIN_UI_RUNNER_PROTOCOL_VERSION,
        },
      };
    }
  }
}
