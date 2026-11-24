// OpenSpec `add-native-plugin-platform` 3.4「Live session updates and attachments」的授权派发地基。
//
// 只做一件事：把 Host 装配阶段签发的 `NativePluginBinding` 接到底层内容 seam
// （`plugin-session-content.ts`）上。
// - 身份只来自绑定：目标会话是 `scope.sessionId`，工作区是 `scope.workspaceKey`，插件是
//   `binding.pluginId`。载荷里没有会话、路径、工作区、插件或 mime 字段，多写一个字段就因
//   `strictObject` 校验失败。
// - 六个读授权各自是独立的能力 ID（`session.attachments.metadata/preview/bytes` 与
//   `session.tools.metadata/input/result`），每次请求只接受**目标恰为本次操作能力**的绑定：
//   没有 `grants` 数组、没有 `session.read` 的隐含传递，也没有一次授权覆盖其他五项。
//   目标不是本操作能力的绑定在复核与任何读取之前就被拒绝。
// - 授权不在这里推导：`verifyBinding` / `deliver` 由 Host 注入（既有 `NativePluginAuthority`
//   直接满足）。派发前复核一次，`deliver` 在读取前后再各复核一次，seam 的每个 `authorize`
//   检查点（读取前、投影后、异步字节读取后）也重跑复核；撤权、重装、客户端附件换代或租约
//   轮换期间读到的内容不交付。
// - 可见性、截断、分页计数、引用解析与大小上限全部留在 `plugin-session-content` 系列模块，
//   这里只做形状转换：字节以有界 base64 交付，交付前再校验一次分片上限。
// - 结果里的会话归属、分支代次与插件私有字段切片都来自 seam 投影；本层不读物理路径、
//   不 resume Agent、不转发内部分发帧，也不把资产 ref 或路径放进任何 DTO。
import {
  getPluginUiCapability,
  PLUGIN_UI_SESSION_ATTACHMENT_BYTES_CAPABILITY,
  PLUGIN_UI_SESSION_ATTACHMENT_METADATA_CAPABILITY,
  PLUGIN_UI_SESSION_ATTACHMENT_PREVIEW_CAPABILITY,
  PLUGIN_UI_SESSION_TOOL_INPUT_CAPABILITY,
  PLUGIN_UI_SESSION_TOOL_METADATA_CAPABILITY,
  PLUGIN_UI_SESSION_TOOL_RESULT_CAPABILITY,
  type SessionId,
  type SessionInfo,
} from "@picode/contracts";
import type { NativePluginBinding } from "@picode/pi-host";
import { isRemoteWorkspaceIdentity } from "@picode/shared";
import { PROTOCOL_V4_LIMITS } from "@picode/shared/picode-protocol-v4";
import { z } from "zod";
import type { PersistedSessionHistorySource } from "./plugin-session-history.js";
import {
  listPluginSessionMessageAttachments,
  listPluginSessionMessageToolCalls,
  readPluginSessionAttachmentBytes,
  readPluginSessionAttachmentPreview,
  readPluginSessionToolInput,
  readPluginSessionToolResult,
  type PluginSessionAttachmentChunk,
  type PluginSessionAttachmentContentPort,
  type PluginSessionContentAuthorize,
  type PluginSessionContentOptions,
  type PluginSessionContentTarget,
  type PluginSessionMessageAttachments,
  type PluginSessionMessageToolCalls,
  type PluginSessionToolInput,
  type PluginSessionToolResult,
} from "./plugin-session-content.js";

/**
 * 操作 kind → 公开目录能力 ID。取值来自目录常量，不在本层另造一套名字；每个操作只能由
 * 目标为该 ID 的绑定交付。
 *
 * | 操作 kind | 能力 ID | 底层入口 |
 * | --- | --- | --- |
 * | attachment-metadata | session.attachments.metadata | listPluginSessionMessageAttachments |
 * | attachment-preview | session.attachments.preview | readPluginSessionAttachmentPreview |
 * | attachment-bytes | session.attachments.bytes | readPluginSessionAttachmentBytes |
 * | tool-metadata | session.tools.metadata | listPluginSessionMessageToolCalls |
 * | tool-input | session.tools.input | readPluginSessionToolInput |
 * | tool-result | session.tools.result | readPluginSessionToolResult |
 */
export const NATIVE_PLUGIN_CONTENT_CAPABILITY_IDS = {
  "attachment-metadata": PLUGIN_UI_SESSION_ATTACHMENT_METADATA_CAPABILITY,
  "attachment-preview": PLUGIN_UI_SESSION_ATTACHMENT_PREVIEW_CAPABILITY,
  "attachment-bytes": PLUGIN_UI_SESSION_ATTACHMENT_BYTES_CAPABILITY,
  "tool-metadata": PLUGIN_UI_SESSION_TOOL_METADATA_CAPABILITY,
  "tool-input": PLUGIN_UI_SESSION_TOOL_INPUT_CAPABILITY,
  "tool-result": PLUGIN_UI_SESSION_TOOL_RESULT_CAPABILITY,
} as const satisfies Record<PluginSessionContentTarget["kind"], string>;

/** 单次附件分片的上限，与 V4 `attachmentRead` 的分片上限同一来源。 */
export const NATIVE_PLUGIN_CONTENT_MAX_CHUNK_BYTES = PROTOCOL_V4_LIMITS.attachmentChunkMaxBytes;

/** 分片编码成 base64 后的字符上限（解码字节上限的严格上界）。 */
const MAX_CHUNK_BASE64_CHARS = Math.ceil(NATIVE_PLUGIN_CONTENT_MAX_CHUNK_BYTES / 3) * 4;

/** 内容选择器（绑定引用、消息 ID）的长度上限；与引用解码器一致。 */
const MAX_SELECTOR_CHARS = 512;

/** 插件可提交的内容请求：只有操作与内容选择器，没有身份字段，也没有能力 ID。 */
export const nativePluginContentRequestSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("attachment-metadata"),
    messageId: z.string().min(1).max(MAX_SELECTOR_CHARS),
  }),
  z.strictObject({
    attachmentId: z.string().min(1).max(MAX_SELECTOR_CHARS),
    kind: z.literal("attachment-preview"),
    limit: z.number().int().min(1).max(NATIVE_PLUGIN_CONTENT_MAX_CHUNK_BYTES),
    offset: z.number().int().min(0),
  }),
  z.strictObject({
    attachmentId: z.string().min(1).max(MAX_SELECTOR_CHARS),
    kind: z.literal("attachment-bytes"),
    limit: z.number().int().min(1).max(NATIVE_PLUGIN_CONTENT_MAX_CHUNK_BYTES),
    offset: z.number().int().min(0),
  }),
  z.strictObject({
    kind: z.literal("tool-metadata"),
    messageId: z.string().min(1).max(MAX_SELECTOR_CHARS),
  }),
  z.strictObject({
    kind: z.literal("tool-input"),
    toolCallId: z.string().min(1).max(MAX_SELECTOR_CHARS),
  }),
  z.strictObject({
    kind: z.literal("tool-result"),
    toolCallId: z.string().min(1).max(MAX_SELECTOR_CHARS),
  }),
]);

export type NativePluginContentRequest = z.infer<typeof nativePluginContentRequestSchema>;

export type NativePluginContentDispatchErrorCode =
  | "content_request_invalid"
  | "content_capability_invalid"
  | "content_scope_invalid"
  | "content_workspace_mismatch"
  | "content_workspace_unverifiable"
  | "content_asset_unavailable"
  | "content_chunk_too_large";

/** 派发器自有门禁错误；授权与 seam 错误按原样上抛，不在这里包装。 */
export class NativePluginContentDispatchError extends Error {
  constructor(
    readonly code: NativePluginContentDispatchErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "NativePluginContentDispatchError";
  }
}

/**
 * 宿主的授权端口：`NativePluginAuthority` 的结构已直接满足它。
 * 只暴露本派发器需要的两个动作，避免把签发票据、帧交付等 Host 内部能力带进来。
 */
export interface NativePluginContentAuthority {
  /** 既有 `NativePluginAuthority.verifyBinding`：签发、安装代次、附件、租约与撤权。 */
  verifyBinding(binding: NativePluginBinding): unknown;
  /** 既有 `NativePluginAuthority.deliver`：执行前与交付前各复核一次。 */
  deliver<T>(binding: NativePluginBinding, input: { produce: () => Promise<T> }): Promise<T>;
}

export interface NativePluginContentDispatchOptions {
  /** Host 装配阶段为本次操作能力签发的绑定：本派发器唯一接受的身份来源。 */
  binding: NativePluginBinding;
  authority: NativePluginContentAuthority;
  /** 权威会话归属与持久消息读口。 */
  source: PersistedSessionHistorySource;
  /** 内容资产所有者的读口；`attachment-preview` / `attachment-bytes` 必需。 */
  attachments?: PluginSessionAttachmentContentPort;
  /** 取消信号：派发前、每个 seam 授权检查点、异步读取后与交付后各检查一次。 */
  signal?: AbortSignal;
}

/** 有界附件分片：base64 编码，附带解码后长度与下一段 offset。 */
export interface NativePluginContentChunk {
  sessionId: string;
  attachmentId: string;
  mediaType: string;
  /** 资产所有者报告的完整字节数（不是分片长度）。 */
  totalBytes: number;
  /** 下一段的 offset；已到末尾时为 null。 */
  nextOffset: number | null;
  /** 本次分片解码后的字节数。 */
  byteLength: number;
  /** 标准 base64 编码的原始字节（不是 data URL）。 */
  bytesBase64: string;
  encoding: "base64";
}

export type NativePluginContentResult =
  | { kind: "attachment-metadata"; attachments: PluginSessionMessageAttachments }
  | { kind: "attachment-preview"; chunk: NativePluginContentChunk }
  | { kind: "attachment-bytes"; chunk: NativePluginContentChunk }
  | { kind: "tool-metadata"; toolCalls: PluginSessionMessageToolCalls }
  | { kind: "tool-input"; input: PluginSessionToolInput }
  | { kind: "tool-result"; result: PluginSessionToolResult };

/**
 * 交付一次已授权的内容读取。
 *
 * 顺序：取消检查 → 解析严格载荷 → 校验绑定目标恰为本次操作能力与会话作用域 → 读取前复核 →
 * 读取（seam：会话事实、投影、内容/资产）→ 交付前复核 → 形状转换 → 返回。任一环节不一致
 * 都以错误结束，不返回部分结果。
 */
export async function dispatchNativePluginContent(
  options: NativePluginContentDispatchOptions,
  payload: unknown,
): Promise<NativePluginContentResult> {
  options.signal?.throwIfAborted();
  const request = parseNativePluginContentRequest(payload);
  const binding = options.binding;
  const sessionId = boundSessionId(binding, request.kind);

  // 读取前复核：撤权、重装、附件换代或租约轮换时连会话读口都不碰。
  options.authority.verifyBinding(binding);

  const result = await options.authority.deliver(binding, {
    produce: () => produceContent(options, binding, sessionId, request),
  });
  // 交付后取消：已交付的结果不再回传，避免把取消后的内容当成有效结果。
  options.signal?.throwIfAborted();
  return result;
}

function parseNativePluginContentRequest(payload: unknown): NativePluginContentRequest {
  const parsed = nativePluginContentRequestSchema.safeParse(payload);
  if (!parsed.success) {
    // 不回显校验明细：载荷可能带着插件想塞进来的身份字段。
    throw new NativePluginContentDispatchError(
      "content_request_invalid",
      "Plugin content request must be exactly one of the six read operations",
    );
  }
  return parsed.data;
}

async function produceContent(
  options: NativePluginContentDispatchOptions,
  binding: NativePluginBinding,
  sessionId: string,
  request: NativePluginContentRequest,
): Promise<NativePluginContentResult> {
  const common: PluginSessionContentOptions = {
    authorize: seamAuthorize(options, binding, sessionId, request.kind),
    pluginId: binding.pluginId,
    source: guardedSource(options, binding),
  };
  const signal = options.signal;

  switch (request.kind) {
    case "attachment-metadata":
      return {
        kind: request.kind,
        attachments: await listPluginSessionMessageAttachments({
          ...common,
          messageId: request.messageId,
          sessionId,
        }),
      };
    case "attachment-preview":
    case "attachment-bytes": {
      const attachments = requireAttachmentPort(options);
      const input = {
        ...common,
        attachments,
        attachmentId: request.attachmentId,
        limit: request.limit,
        offset: request.offset,
        sessionId,
      };
      const chunk =
        request.kind === "attachment-preview"
          ? await readPluginSessionAttachmentPreview(input)
          : await readPluginSessionAttachmentBytes(input);
      // 异步字节读取返回后再检查取消：迟到的分片不交付。
      signal?.throwIfAborted();
      return { kind: request.kind, chunk: boundedChunk(chunk, request.limit) };
    }
    case "tool-metadata":
      return {
        kind: request.kind,
        toolCalls: await listPluginSessionMessageToolCalls({
          ...common,
          messageId: request.messageId,
          sessionId,
        }),
      };
    case "tool-input":
      return {
        input: await readPluginSessionToolInput({
          ...common,
          sessionId,
          toolCallId: request.toolCallId,
        }),
        kind: request.kind,
      };
    case "tool-result":
      return {
        kind: request.kind,
        result: await readPluginSessionToolResult({
          ...common,
          sessionId,
          toolCallId: request.toolCallId,
        }),
      };
  }
}

/**
 * seam 的授权门禁：每个检查点都要求「请求的 session 与本绑定一致」「seam 就是本次操作」
 * 「绑定此刻仍权威」。读取前、投影后、异步字节读取后都会走到这里。
 */
function seamAuthorize(
  options: NativePluginContentDispatchOptions,
  binding: NativePluginBinding,
  sessionId: string,
  kind: NativePluginContentRequest["kind"],
): PluginSessionContentAuthorize {
  return (request) => {
    options.signal?.throwIfAborted();
    if (request.sessionId !== sessionId || request.target.kind !== kind) return false;
    // 复核失败按结构化授权错误上抛，不降级成 `content_scope_denied`。
    options.authority.verifyBinding(binding);
    return true;
  };
}

/**
 * 会话事实读口：`getSession` 之后立即核对工作区归属，因此越界会话连 `messages` 都不读。
 * `messages` 不重核工作区——seam 在读完正文后还会再走一次授权检查点。
 */
function guardedSource(
  options: NativePluginContentDispatchOptions,
  binding: NativePluginBinding,
): PersistedSessionHistorySource {
  const source = options.source;
  const signal = options.signal;
  return {
    async getSession(sessionID: SessionId) {
      signal?.throwIfAborted();
      const session = await source.getSession(sessionID);
      signal?.throwIfAborted();
      if (session) assertBoundWorkspace(binding, session);
      return session;
    },
    async messages(input) {
      signal?.throwIfAborted();
      const messages = await source.messages(input);
      signal?.throwIfAborted();
      return messages;
    },
  };
}

function requireAttachmentPort(
  options: NativePluginContentDispatchOptions,
): PluginSessionAttachmentContentPort {
  if (!options.attachments) {
    throw new NativePluginContentDispatchError(
      "content_asset_unavailable",
      "Plugin content bytes require an attachment content port",
    );
  }
  return options.attachments;
}

/** 分片形状转换：交付前再校验一次上限，防止端口返回超过本次 `limit` 的字节。 */
function boundedChunk(
  chunk: PluginSessionAttachmentChunk,
  limit: number,
): NativePluginContentChunk {
  if (
    chunk.bytes.byteLength > limit ||
    chunk.bytes.byteLength > NATIVE_PLUGIN_CONTENT_MAX_CHUNK_BYTES
  ) {
    throw new NativePluginContentDispatchError(
      "content_chunk_too_large",
      "Attachment chunk exceeds the bounded read limit",
    );
  }
  const bytesBase64 = Buffer.from(chunk.bytes).toString("base64");
  if (bytesBase64.length > MAX_CHUNK_BASE64_CHARS) {
    throw new NativePluginContentDispatchError(
      "content_chunk_too_large",
      "Attachment chunk exceeds the bounded base64 limit",
    );
  }
  return {
    attachmentId: chunk.attachmentId,
    byteLength: chunk.bytes.byteLength,
    bytesBase64,
    encoding: "base64",
    mediaType: chunk.mediaType,
    nextOffset: chunk.nextOffset,
    sessionId: chunk.sessionId,
    totalBytes: chunk.totalBytes,
  };
}

/**
 * 绑定的目标会话。绑定必须同时满足：
 * - 目标是公开目录里本次操作对应的那个能力 ID 与当前契约版本（其他内容能力、`session.read`、
 *   legacy kind 与旧版本都不能借用）；
 * - 作用域是带会话与工作区的 `session` 作用域；工作区级、资源级或缺少字段的作用域都不行。
 */
function boundSessionId(
  binding: NativePluginBinding,
  kind: NativePluginContentRequest["kind"],
): string {
  const capabilityId = NATIVE_PLUGIN_CONTENT_CAPABILITY_IDS[kind];
  const capability = getPluginUiCapability(capabilityId);
  if (!capability) {
    throw new NativePluginContentDispatchError(
      "content_capability_invalid",
      `Published plugin capability is unavailable: ${capabilityId}`,
    );
  }
  if (
    binding.target.family !== "capability" ||
    binding.target.id !== capability.id ||
    binding.target.version !== capability.contractVersion
  ) {
    throw new NativePluginContentDispatchError(
      "content_capability_invalid",
      `Plugin binding does not target the ${capability.id} contract for this read`,
    );
  }
  const scope = binding.scope;
  if (scope.kind !== "session" || !scope.sessionId?.trim() || !scope.workspaceKey?.trim()) {
    throw new NativePluginContentDispatchError(
      "content_scope_invalid",
      "Plugin content binding is not a session scope with a workspace",
    );
  }
  return scope.sessionId;
}

/**
 * 会话的权威工作区 key，与 `listSessions` 的工作区过滤同一表达式：
 * 有身份按身份隔离（远端工作区不以路径认亲），否则 `path` 是工作区路径的遗留镜像，
 * `directory` 是会话 cwd。两者都是 Host 用同一个 `workspacePath` 写入的值。
 */
function authoritativeSessionWorkspaceKey(session: SessionInfo): string | null {
  // 逐字段去空白后取第一个非空值：whitespace-only 的 `path` 不能顶掉可用的 `directory`。
  const key = session.workspaceID?.trim() || session.path?.trim() || session.directory?.trim();
  return key ? key : null;
}

/**
 * 工作区核对：严格相等，不做大小写、分隔符或 `realpath` 归一；规则与 3.3 历史交付一致，
 * 避免两条读取路径对「同一个工作区」给出不同答案。
 */
function assertBoundWorkspace(binding: NativePluginBinding, session: SessionInfo): void {
  const bound = binding.scope.workspaceKey?.trim();
  if (!bound) {
    throw new NativePluginContentDispatchError(
      "content_scope_invalid",
      "Plugin content binding carries no workspace key",
    );
  }
  const actual = authoritativeSessionWorkspaceKey(session);
  if (!actual) {
    // 三个字段都为空：无法证明归属，fail closed，不放行也不猜。
    throw new NativePluginContentDispatchError(
      "content_workspace_unverifiable",
      "Session carries no authoritative workspace key",
    );
  }
  // 旧远端记录可能尚未搬迁 identity；不能用其本地路径镜像验证正文权限。
  const sessionDirectory = session.directory?.trim();
  if (
    actual !== bound ||
    isRemoteWorkspaceIdentity(actual) ||
    (sessionDirectory !== undefined && isRemoteWorkspaceIdentity(sessionDirectory))
  ) {
    throw new NativePluginContentDispatchError(
      "content_workspace_mismatch",
      "Session is outside the bound workspace",
    );
  }
}