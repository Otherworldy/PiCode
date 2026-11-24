/**
 * 原生插件 `select-file` 的「一次性平台选择票据」与「私有 Host 交接」wire 契约
 * （OpenSpec `add-native-plugin-platform`，task 4.6 的中间层）。
 *
 * 已有两段各自完工：客户端适配拿到选中项（`plugin-scoped-platform-intents`），Host 引用所有者
 * 把选中项换成受管引用（`nativePluginFileReferences`）。这里补的是**中间那一层**的身份与一次性：
 *
 * - 插件帧里仍然只有意图 ID。票据由 Host 签发、只交给当前已认证客户端，插件看不到；
 *   交接帧是 Host ↔ 已认证客户端的私有通道，插件自报的附件、工作区、实例或来源一律无效。
 * - 票据只是「本次交接被允许」的有界凭据，不是授权库：能力授权仍只有 `plugin_capability_grants.json`
 *   与 `NativePluginAuthority`。票据逐字段绑定 scope、实例与来源，一次性消费。
 * - 交接载荷只有两种：桌面工作区绝对路径（Host 读取端口再按真实路径复核边界），
 *   手机本机文件的有界字节 + 原始展示名（引用所有者清洗成 basename）。
 *   两者都不接受插件提供的路径、工作区 key、实例或客户端类别。
 * - 回执只有稳定码：`pluginPlatformHandoverReceipt()` 是纯函数，路径、工作区 key、票据、
 *   存储键和客户端句柄都不进入共享 `select-file` 回执。
 */

import { z } from "zod";
import { PROTOCOL_V4_LIMITS } from "./picode-protocol-v4/core.js";
import { zcodeWorkspaceRefSchema } from "./picode-protocol-legacy-types.js";
import { zcodeNativePluginSelectionInstanceHandleSchema } from "./picode-protocol/native-plugin-platform-selection.js";
import {
  PLUGIN_SCOPED_PLATFORM_FILE_REFERENCE_SOURCES,
  type PluginScopedPlatformClientKind,
  type PluginScopedPlatformFileReference,
  type PluginScopedPlatformFileReferenceSource,
  type PluginScopedPlatformIntentResult,
} from "./plugin-scoped-platform-intents.js";

/** 票据或交接载荷语义不兼容变化时递增；已发布的帧与字段只做追加。 */
export const PLUGIN_PLATFORM_SELECTION_HANDOVER_CONTRACT_VERSION = 1;

/**
 * 两条 Host → CLI 复核帧的名字，与 `zcodeProtocolMethods` 的
 * `nativePluginSelectionTicket` / `nativePluginHandoverSelectedFile` 同值。
 *
 * 票据、交接与引用三个所有者都在窗口 Host；CLI 只回答「实例绑定、附件、来源与授权是否仍是
 * 当前的」。因此这两条帧只承载实例身份，不承载票据与选中项：票据本身与桌面路径 / 手机字节
 * 留在 Host 与已认证客户端之间的私有通道上，也不进入任何插件可见帧。
 */
export const PLUGIN_PLATFORM_SELECTION_TICKET_METHOD = "nativePlugin/selectionTicket";
export const PLUGIN_PLATFORM_SELECTION_HANDOVER_METHOD = "nativePlugin/handoverSelectedFile";

/**
 * 票据上限。`ttlMs` 是「用户刚做完选择」的窗口；`maxTickets` 是每个所有者的并发选择数；
 * `maxTombstones` 只为区分「已用」与「未知」保留有界墓碑，不为历史重放付内存。
 */
export const PLUGIN_PLATFORM_SELECTION_LIMITS = {
  ttlMs: 2 * 60_000,
  maxTickets: 32,
  maxTombstones: 64,
} as const;

/**
 * 单次交接的字节上限：与既有附件上行同口径，超过就按超限拒绝，不截断、不静默降级。
 * 手机端必须在读取 `File` 之前用 `size` 先比一次，避免为大文件分配内存。
 */
export const PLUGIN_PLATFORM_SELECTION_MAX_BYTES = PROTOCOL_V4_LIMITS.attachmentMaxBytes;

/** base64 正文的字符上界：解码后的字节数上限决定它不会更长。 */
export const PLUGIN_PLATFORM_SELECTION_MAX_BASE64_CHARS =
  Math.ceil(PLUGIN_PLATFORM_SELECTION_MAX_BYTES / 3) * 4;

/** 桌面选中项的绝对路径上界；与 workspace 协议字段同口径。 */
export const PLUGIN_PLATFORM_SELECTION_PATH_MAX_CHARS = 4_096;

/**
 * 客户端原始展示名上界。它只用于展示：引用所有者仍会取 basename、去控制字符并截断到
 * `PLUGIN_SCOPED_PLATFORM_DISPLAY_NAME_MAX_CHARS`，这里只拒绝无界载荷。
 */
export const PLUGIN_PLATFORM_SELECTION_DISPLAY_NAME_MAX_CHARS = 1_024;

/**
 * 票据 ID：32 字节随机 base64url，43 字符，与实例令牌同口径。
 * 没有 `/`、`\`、`:`、`.`、`%`，所以既不是路径也不是 URL——插件即便猜到字段名，
 * 也无法把目标编码进票据。
 */
export const PLUGIN_PLATFORM_SELECTION_TICKET_ID_PATTERN = /^[A-Za-z0-9_-]{43}$/u;

export function isPluginPlatformSelectionTicketId(value: unknown): value is string {
  return typeof value === "string" && PLUGIN_PLATFORM_SELECTION_TICKET_ID_PATTERN.test(value);
}

const ticketIdSchema = z.string().regex(PLUGIN_PLATFORM_SELECTION_TICKET_ID_PATTERN);
const referenceSourceSchema = z.enum(PLUGIN_SCOPED_PLATFORM_FILE_REFERENCE_SOURCES);

/**
 * 签发回执：票据对插件不可见，只发给当前已认证客户端。
 * 形状里没有 scope、实例、工作区、路径或授权信息，客户端能拿到的只有「可以交接这一次」。
 */
export const pluginPlatformSelectionTicketSchema = z.strictObject({
  ticketId: ticketIdSchema,
  source: referenceSourceSchema,
  expiresAt: z.number().int().positive(),
});
export type PluginPlatformSelectionTicket = z.infer<typeof pluginPlatformSelectionTicketSchema>;

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/**
 * 纯 JS base64 编码：不依赖 `Buffer`（渲染进程没有）或 `btoa`（Node 之外不一定有），
 * 手机本机文件字节与 Host 之间因此只有一种编码。
 */
export function encodePluginPlatformHandoverBytes(bytes: Uint8Array): string {
  let encoded = "";
  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index] ?? 0;
    const second = bytes[index + 1];
    const third = bytes[index + 2];
    encoded += BASE64_ALPHABET.charAt(first >> 2);
    encoded += BASE64_ALPHABET.charAt(((first & 0b11) << 4) | ((second ?? 0) >> 4));
    encoded +=
      second === undefined
        ? "="
        : BASE64_ALPHABET.charAt(((second & 0b1111) << 2) | ((third ?? 0) >> 6));
    encoded += third === undefined ? "=" : BASE64_ALPHABET.charAt(third & 0b111111);
  }
  return encoded;
}

/**
 * 逐字符校验 base64 并返回解码后的字节数：填充只允许出现在末尾且不超过两个。
 * 返回 `null` 表示形状不合格，调用方按 `invalid-selection` 拒绝。
 */
export function pluginPlatformHandoverByteLength(value: string): number | null {
  if (value.length % 4 !== 0) return null;
  let padding = 0;
  let contentEnd = value.length;
  while (contentEnd > 0 && value.charCodeAt(contentEnd - 1) === 61) {
    padding += 1;
    contentEnd -= 1;
  }
  if (padding > 2) return null;
  for (let index = 0; index < contentEnd; index += 1) {
    const code = value.charCodeAt(index);
    const valid =
      (code >= 65 && code <= 90) ||
      (code >= 97 && code <= 122) ||
      (code >= 48 && code <= 57) ||
      code === 43 ||
      code === 47;
    if (!valid) return null;
  }
  return (value.length / 4) * 3 - padding;
}

/** 解码已经过 `pluginPlatformHandoverByteLength` 的 base64；不合格时返回 null。 */
export function decodePluginPlatformHandoverBytes(value: string): Uint8Array | null {
  const byteLength = pluginPlatformHandoverByteLength(value);
  if (byteLength === null) return null;
  const bytes = new Uint8Array(byteLength);
  let offset = 0;
  let buffer = 0;
  let bits = 0;
  for (let index = 0; index < value.length; index += 1) {
    const character = value.charAt(index);
    if (character === "=") break;
    const digit = BASE64_ALPHABET.indexOf(character);
    if (digit < 0) return null;
    buffer = (buffer << 6) | digit;
    bits += 6;
    if (bits < 8) continue;
    bits -= 8;
    bytes[offset] = (buffer >> bits) & 0xff;
    offset += 1;
  }
  return offset === byteLength ? bytes : null;
}

const clientDeviceSelectionSchema = z
  .strictObject({
    source: z.literal("client-device"),
    displayName: z.string().min(1).max(PLUGIN_PLATFORM_SELECTION_DISPLAY_NAME_MAX_CHARS),
    contentLength: z.number().int().min(0).max(PLUGIN_PLATFORM_SELECTION_MAX_BYTES),
    base64: z.string().max(PLUGIN_PLATFORM_SELECTION_MAX_BASE64_CHARS),
  })
  .superRefine((value, context) => {
    const decodedBytes = pluginPlatformHandoverByteLength(value.base64);
    if (decodedBytes === null) {
      context.addIssue({ code: "custom", message: "invalid base64", path: ["base64"] });
      return;
    }
    if (decodedBytes > PLUGIN_PLATFORM_SELECTION_MAX_BYTES) {
      context.addIssue({
        code: "too_big",
        maximum: PLUGIN_PLATFORM_SELECTION_MAX_BYTES,
        origin: "number",
        inclusive: true,
        message: "selection exceeds the handover byte limit",
        path: ["contentLength"],
      });
      return;
    }
    // 长度必须与正文一致：客户端不能靠少报 contentLength 绕过 Host 的上限检查。
    if (decodedBytes !== value.contentLength) {
      context.addIssue({
        code: "custom",
        message: "contentLength must equal the decoded byte length",
        path: ["contentLength"],
      });
    }
  });

/**
 * 交接选中项：桌面只有工作区绝对路径，手机只有有界字节与原始展示名。
 * 两种形状都没有工作区 key、客户端类别、实例、插件 ID 或路径以外的句柄。
 */
export const pluginPlatformHandoverSelectionSchema = z.discriminatedUnion("source", [
  z.strictObject({
    source: z.literal("workspace"),
    path: z.string().min(1).max(PLUGIN_PLATFORM_SELECTION_PATH_MAX_CHARS),
  }),
  clientDeviceSelectionSchema,
]);
export type PluginPlatformHandoverSelection = z.infer<typeof pluginPlatformHandoverSelectionSchema>;

/** 已认证客户端 → Host 的交接帧：只有票据 ID 与选中项，身份由 Host 从真实连接推导。 */
export const pluginPlatformHandoverRequestSchema = z.strictObject({
  ticketId: ticketIdSchema,
  selection: pluginPlatformHandoverSelectionSchema,
});
export type PluginPlatformHandoverRequest = z.infer<typeof pluginPlatformHandoverRequestSchema>;

/** 交接帧被拒的稳定诊断；`unexpected-field` 就是「插件自报身份」的诊断。 */
export const PLUGIN_PLATFORM_HANDOVER_REQUEST_REJECTIONS = [
  "invalid-request",
  "unexpected-field",
  "malformed-ticket",
  "invalid-selection",
  "selection-too-large",
] as const;
export type PluginPlatformHandoverRequestRejection =
  (typeof PLUGIN_PLATFORM_HANDOVER_REQUEST_REJECTIONS)[number];

export type PluginPlatformHandoverRequestParseResult =
  | { ok: true; request: PluginPlatformHandoverRequest }
  | { ok: false; reason: PluginPlatformHandoverRequestRejection };

const REQUEST_FIELDS = ["ticketId", "selection"] as const;
const WORKSPACE_SELECTION_FIELDS = ["source", "path"] as const;
const CLIENT_SELECTION_FIELDS = ["source", "displayName", "contentLength", "base64"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasUnknownKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).some((key) => !allowed.includes(key));
}

function classifySelectionIssues(error: z.ZodError): PluginPlatformHandoverRequestRejection {
  for (const issue of error.issues) {
    if (issue.code === "unrecognized_keys") return "unexpected-field";
    if (issue.code === "too_big" && issue.path.includes("contentLength")) {
      return "selection-too-large";
    }
  }
  return "invalid-selection";
}

/**
 * 解析交接帧。额外字段（`workspaceKey` / `clientKind` / `pluginId` / `instanceId` / `connection*`
 * …）在票据被读取之前就按 `unexpected-field` 拒绝，不合格的帧连票据都不消耗。
 */
export function parsePluginPlatformHandoverRequest(
  input: unknown,
): PluginPlatformHandoverRequestParseResult {
  if (!isRecord(input)) return { ok: false, reason: "invalid-request" };
  if (hasUnknownKeys(input, REQUEST_FIELDS)) return { ok: false, reason: "unexpected-field" };
  if (!isPluginPlatformSelectionTicketId(input.ticketId)) {
    return { ok: false, reason: "malformed-ticket" };
  }

  const selection = input.selection;
  if (!isRecord(selection)) return { ok: false, reason: "invalid-selection" };
  const source = selection.source;
  if (source === "workspace") {
    if (hasUnknownKeys(selection, WORKSPACE_SELECTION_FIELDS)) {
      return { ok: false, reason: "unexpected-field" };
    }
    const path = selection.path;
    if (
      typeof path !== "string" ||
      path.length === 0 ||
      path.length > PLUGIN_PLATFORM_SELECTION_PATH_MAX_CHARS
    ) {
      return { ok: false, reason: "invalid-selection" };
    }
  } else if (source === "client-device") {
    if (hasUnknownKeys(selection, CLIENT_SELECTION_FIELDS)) {
      return { ok: false, reason: "unexpected-field" };
    }
    const displayName = selection.displayName;
    if (
      typeof displayName !== "string" ||
      displayName.length === 0 ||
      displayName.length > PLUGIN_PLATFORM_SELECTION_DISPLAY_NAME_MAX_CHARS
    ) {
      return { ok: false, reason: "invalid-selection" };
    }
    const contentLength = selection.contentLength;
    if (typeof contentLength !== "number") return { ok: false, reason: "invalid-selection" };
    // 先按申报大小拒绝，再解码：大文件不在这里分配内存。
    if (contentLength > PLUGIN_PLATFORM_SELECTION_MAX_BYTES) {
      return { ok: false, reason: "selection-too-large" };
    }
  } else {
    return { ok: false, reason: "invalid-selection" };
  }

  const parsed = pluginPlatformHandoverRequestSchema.safeParse(input);
  if (parsed.success) return { ok: true, request: parsed.data };
  return { ok: false, reason: classifySelectionIssues(parsed.error) };
}

/** 读回签发回执；形状不合约时返回 null，由调用方丢弃该帧。 */
export function parsePluginPlatformSelectionTicket(
  input: unknown,
): PluginPlatformSelectionTicket | null {
  const parsed = pluginPlatformSelectionTicketSchema.safeParse(input);
  return parsed.success ? parsed.data : null;
}

/**
 * Host 交接的精确结果：原因只给 Host 日志与测试，回执只有稳定码。
 *
 * 拒绝码与引用所有者同源（`invalid-scope`、`target-*`、`attachment-*`、`reference-capacity`），
 * 票据层再补 `ticket-*`、`attachment-mismatch`、`instance-not-authorized` 与 `source-mismatch`。
 */
export const PLUGIN_PLATFORM_HANDOVER_REJECTIONS = [
  "invalid-request",
  "attachment-not-attested",
  "ticket-unknown",
  "ticket-used",
  "ticket-expired",
  "attachment-mismatch",
  "instance-not-authorized",
  "source-mismatch",
  "invalid-scope",
  "attachment-generation-stale",
  "attachment-not-authorized",
  "target-outside-workspace",
  "target-not-regular-file",
  "target-too-large",
  "target-unreadable",
  "file-too-large",
  "reference-capacity",
] as const;
export type PluginPlatformHandoverRejectionReason =
  (typeof PLUGIN_PLATFORM_HANDOVER_REJECTIONS)[number];

export const PLUGIN_PLATFORM_HANDOVER_FAILURES = [
  "source-read-failed",
  "storage-write-failed",
  "storage-read-failed",
  "reference-id-unavailable",
] as const;
export type PluginPlatformHandoverFailureReason =
  (typeof PLUGIN_PLATFORM_HANDOVER_FAILURES)[number];

export type PluginPlatformHandoverHostResult =
  | { status: "handed-over"; reference: PluginScopedPlatformFileReference }
  | { status: "rejected"; reason: PluginPlatformHandoverRejectionReason }
  | { status: "failed"; reason: PluginPlatformHandoverFailureReason };

const REJECTION_RECEIPTS: Readonly<
  Record<PluginPlatformHandoverRejectionReason, PluginScopedPlatformIntentResult>
> = Object.freeze({
  // 帧形状不合格：插件自报字段、坏票据或坏选中项都不能被当作「目标」。
  "invalid-request": { intent: "select-file", status: "rejected", reason: "target-kind-mismatch" },
  // 连接未认证或已换代：没有可用附件，选择结果不能交给任何插件。
  "attachment-not-attested": {
    intent: "select-file",
    status: "rejected",
    reason: "client-not-paired",
  },
  // 票据未知/已用与已过期分开：前者是重放或猜测，后者只是慢了。
  "ticket-unknown": { intent: "select-file", status: "rejected", reason: "reference-unknown" },
  "ticket-used": { intent: "select-file", status: "rejected", reason: "reference-unknown" },
  "ticket-expired": { intent: "select-file", status: "rejected", reason: "reference-expired" },
  // 票据绑定与当前连接、来源、作用域或实例不符。
  "attachment-mismatch": {
    intent: "select-file",
    status: "rejected",
    reason: "reference-scope-mismatch",
  },
  "instance-not-authorized": {
    intent: "select-file",
    status: "rejected",
    reason: "client-not-paired",
  },
  "source-mismatch": {
    intent: "select-file",
    status: "rejected",
    reason: "reference-scope-mismatch",
  },
  "invalid-scope": {
    intent: "select-file",
    status: "rejected",
    reason: "reference-scope-mismatch",
  },
  "attachment-generation-stale": {
    intent: "select-file",
    status: "rejected",
    reason: "reference-scope-mismatch",
  },
  "attachment-not-authorized": {
    intent: "select-file",
    status: "rejected",
    reason: "client-not-paired",
  },
  // 选中项本身不合格：越界、非普通文件、不可读都不是「选中成功」。
  "target-outside-workspace": {
    intent: "select-file",
    status: "rejected",
    reason: "target-kind-mismatch",
  },
  "target-not-regular-file": {
    intent: "select-file",
    status: "rejected",
    reason: "target-kind-mismatch",
  },
  "target-unreadable": {
    intent: "select-file",
    status: "rejected",
    reason: "target-kind-mismatch",
  },
  // 超限与容量已满：已经尝试过，属于失败而不是拒绝。
  "target-too-large": { intent: "select-file", status: "failed", reason: "file-handover-failed" },
  "file-too-large": { intent: "select-file", status: "failed", reason: "file-handover-failed" },
  "reference-capacity": { intent: "select-file", status: "failed", reason: "file-handover-failed" },
});

/**
 * Host 结果 → 共享 `select-file` 回执。纯函数，只输出稳定码：没有 `detail`、路径、
 * 工作区 key、存储键或票据，因此序列化后不会泄露客户端与 Host 的内部标识。
 */
export function pluginPlatformHandoverReceipt(
  result: PluginPlatformHandoverHostResult,
): PluginScopedPlatformIntentResult {
  if (result.status === "handed-over") {
    return { intent: "select-file", status: "selected", reference: result.reference };
  }
  if (result.status === "failed") {
    return { intent: "select-file", status: "failed", reason: "file-handover-failed" };
  }
  return REJECTION_RECEIPTS[result.reason];
}

/** 票据来源必须与该客户端类别的设备表一致；Web 两个来源都不接受。 */
export function pluginPlatformSelectionSourceMatchesClient(
  source: PluginScopedPlatformFileReferenceSource,
  clientKind: PluginScopedPlatformClientKind,
): boolean {
  if (clientKind === "desktop") return source === "workspace";
  if (clientKind === "mobile") return source === "client-device";
  return false;
}

/**
 * 每条已认证附件一条的私有选择通道：桌面 continuous 与配对手机 replayable 共用同一实现，
 * 身份、来源、实例与作用域都由 Host 侧端口给出，请求里没有可以覆盖它们的字段。
 */
export const PLUGIN_PLATFORM_SELECTION_CHANNEL_COMMANDS = {
  /** 申请一张一次性票据。 */
  ticket: "ticket",
  /** 把选中项换成受管引用。 */
  handover: "handover",
  /** 打开此前签发的 `workspace` 引用（受控打开，独立授权）。 */
  open: "open",
} as const;
export type PluginPlatformSelectionChannelCommand =
  (typeof PLUGIN_PLATFORM_SELECTION_CHANNEL_COMMANDS)[keyof typeof PLUGIN_PLATFORM_SELECTION_CHANNEL_COMMANDS];

/**
 * 票据签发被拒的稳定原因。`not-authorized` 覆盖「附件/工作区没有回执」与「CLI 复核不通过」，
 * 不在回执里区分内部状态；`invalid-request` 同时用于 Web 客户端与远端工作区这两类不可执行上下文。
 */
export const PLUGIN_PLATFORM_SELECTION_ISSUE_REJECTIONS = [
  "invalid-request",
  "source-mismatch",
  "not-authorized",
  "ticket-capacity",
  "disposed",
] as const;
export type PluginPlatformSelectionIssueRejection =
  (typeof PLUGIN_PLATFORM_SELECTION_ISSUE_REJECTIONS)[number];

/**
 * 申请票据：只给工作区（本次交接属于哪个工作区）与实例句柄。来源由设备表按已认证的
 * 客户端类别决定，`hostId`、附件 id、连接代次、客户端类别都只能由 Host 侧端口给出。
 */
export const pluginPlatformSelectionTicketRequestSchema = z.strictObject({
  workspace: zcodeWorkspaceRefSchema,
  instance: zcodeNativePluginSelectionInstanceHandleSchema,
});
export type PluginPlatformSelectionTicketRequest = z.infer<
  typeof pluginPlatformSelectionTicketRequestSchema
>;

/** 签发回执：与 `pluginPlatformSelectionTicketSchema` 同形，拒绝时只有稳定码。 */
export const pluginPlatformSelectionTicketOutcomeSchema = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("issued"), ticket: pluginPlatformSelectionTicketSchema }),
  z.strictObject({
    status: z.literal("rejected"),
    reason: z.enum(PLUGIN_PLATFORM_SELECTION_ISSUE_REJECTIONS),
  }),
]);
export type PluginPlatformSelectionTicketOutcome = z.infer<
  typeof pluginPlatformSelectionTicketOutcomeSchema
>;

/** 交接命令的载荷：工作区 + 既有交接帧（票据 + 选中项），没有额外字段可写。 */
export const pluginPlatformSelectionHandoverRequestSchema = z.strictObject({
  workspace: zcodeWorkspaceRefSchema,
  request: pluginPlatformHandoverRequestSchema,
});
export type PluginPlatformSelectionHandoverRequest = z.infer<
  typeof pluginPlatformSelectionHandoverRequestSchema
>;

/**
 * 受控打开的载荷、拒绝码与结果在 `plugin-platform-selection-open.ts`；这里只转出，
 * 公开入口与形状与拆分前一致。
 */
export * from "./plugin-platform-selection-open.js";
