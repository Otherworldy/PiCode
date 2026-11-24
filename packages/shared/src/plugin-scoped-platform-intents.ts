import { z } from "zod";

/**
 * 原生插件「受控平台意图」的共享契约（OpenSpec `add-native-plugin-platform`，task 4.6 的契约切片）。
 *
 * 三条边界缺任何一条都不能宣告可用：
 * 1. 插件帧只有意图 ID、Host 之前签发的不透明引用和有界剪贴板文本。没有路径、URL、shell
 *    命令或 `openWith` 之类的执行参数：`strictObject` 让多写一个字段整帧无效，引用 ID 只
 *    接受 base64url 字符，因此路径和 URL 连编码进引用的形状都没有。
 * 2. 只有 Host 解析后的目标才带具体的 url 或**工作区相对路径**，并且只发给当前已认证的
 *    客户端。插件自报的工作区、附件、设备都不是身份凭据；未配对的请求按 `client-not-paired`
 *    拒绝，而不是退化成「调用成功」。
 * 3. 文件选择只有单文件语义：桌面在目标工作区里选（workspace-host），配对手机在本机选后
 *    经授权转交（client-device）。两者都用受管引用交付，引用自带 `source`，所以手机本地
 *    文件不会被当成桌面工作区路径；用户取消是独立的 `cancelled` 终态，不写成失败或成功。
 *
 * 本文件只发布契约、可用性表与纯校验：`resolvePluginScopedPlatformIntentAvailability`
 * 就是能力目录要按客户端宣告的那张表，实际执行端口（桌面 continuous / 配对手机 replayable、
 * 独立 Web）由各客户端适配器注入。契约存在不代表生产接线已完成。
 */

/** 意图 ID 或语义发生不兼容变化时递增；已发布 ID 只做追加。 */
export const PLUGIN_SCOPED_PLATFORM_INTENT_CONTRACT_VERSION = 1;

/** 客户端类别与 Host 的 attachment 同名：桌面连续流、配对手机可恢复流、独立 Web。 */
export const PLUGIN_SCOPED_PLATFORM_CLIENT_KINDS = ["desktop", "mobile", "web"] as const;
export type PluginScopedPlatformClientKind = (typeof PLUGIN_SCOPED_PLATFORM_CLIENT_KINDS)[number];

/** 意图 ID 面向产品语义，与能力目录里的 ID 一一对应。 */
export const PLUGIN_SCOPED_PLATFORM_INTENT_KINDS = [
  "copy-text",
  "open-url",
  "open-workspace-file",
  "select-file",
] as const;
export type PluginScopedPlatformIntentKind = (typeof PLUGIN_SCOPED_PLATFORM_INTENT_KINDS)[number];

/** 操作落在哪台设备：客户端设备（本机剪贴板/浏览器），还是持有目标工作区的宿主。 */
export const PLUGIN_SCOPED_PLATFORM_INTENT_DEVICES = ["client-device", "workspace-host"] as const;
export type PluginScopedPlatformIntentDevice =
  (typeof PLUGIN_SCOPED_PLATFORM_INTENT_DEVICES)[number];

/**
 * 平台可用性表的设备归属部分：意图 × 客户端 → 实际执行设备。
 *
 * - `open-workspace-file` 永远属于目标工作区宿主。是否可达由客户端类别决定：只有桌面客户端
 *   能驱动该宿主的系统默认应用，手机/Web 拿到的是 `workspace-host-requires-desktop-client`。
 * - `select-file` 随客户端变化：桌面在目标工作区里选，配对手机在本机选后转交。这正是
 *   「桌面选择」与「手机本地文件转交」必须分开验证、也不能共用一条路径判断的原因。
 */
export const PLUGIN_SCOPED_PLATFORM_INTENT_DEVICE_TABLE: Readonly<
  Record<
    PluginScopedPlatformClientKind,
    Readonly<Record<PluginScopedPlatformIntentKind, PluginScopedPlatformIntentDevice>>
  >
> = Object.freeze({
  desktop: Object.freeze({
    "copy-text": "client-device",
    "open-url": "client-device",
    "open-workspace-file": "workspace-host",
    "select-file": "workspace-host",
  }),
  mobile: Object.freeze({
    "copy-text": "client-device",
    "open-url": "client-device",
    "open-workspace-file": "workspace-host",
    "select-file": "client-device",
  }),
  web: Object.freeze({
    "copy-text": "client-device",
    "open-url": "client-device",
    "open-workspace-file": "workspace-host",
    "select-file": "client-device",
  }),
});

export function pluginScopedPlatformIntentDevice(
  intent: PluginScopedPlatformIntentKind,
  clientKind: PluginScopedPlatformClientKind,
): PluginScopedPlatformIntentDevice {
  return PLUGIN_SCOPED_PLATFORM_INTENT_DEVICE_TABLE[clientKind][intent];
}

/** 剪贴板写入是同步交付，不给插件无界载荷；客户端端口必须用同一个上限。 */
export const PLUGIN_SCOPED_PLATFORM_CLIPBOARD_MAX_CHARS = 64_000;

/** 选中文件的展示名上限；它只用于展示，不参与路径判定。 */
export const PLUGIN_SCOPED_PLATFORM_DISPLAY_NAME_MAX_CHARS = 256;

/** Host 解析后的工作区相对路径上限。 */
export const PLUGIN_SCOPED_PLATFORM_RELATIVE_PATH_MAX_CHARS = 1_024;

export const PLUGIN_SCOPED_PLATFORM_URL_MAX_CHARS = 4_096;

/** 唯一放行的外链协议；`javascript:`、`file:`、`data:` 与相对地址一律不接受。 */
export const PLUGIN_SCOPED_PLATFORM_OPEN_URL_PROTOCOLS = ["http:", "https:"] as const;

/**
 * Host 签发的不透明引用：只允许 base64url 字符，长度有下界。
 * 没有 `/`、`\`、`:`、`%`，所以既不是路径也不是 URL，插件也无法把目标伪装成引用塞进来。
 * 正则里的上界与 `PLUGIN_SCOPED_PLATFORM_REFERENCE_ID_MAX_CHARS` 必须一致。
 */
export const PLUGIN_SCOPED_PLATFORM_REFERENCE_ID_MAX_CHARS = 128;
export const PLUGIN_SCOPED_PLATFORM_REFERENCE_ID_PATTERN = /^[A-Za-z0-9_-]{16,128}$/u;

/** 文件选择只有单文件语义：没有 `multiple`，也没有文件数组形态的入参或回执。 */
export const PLUGIN_SCOPED_PLATFORM_SELECTED_FILE_LIMIT = 1;

/** 受管引用的来源：目标工作区内的文件，还是客户端本机选取后经授权转交的文件。 */
export const PLUGIN_SCOPED_PLATFORM_FILE_REFERENCE_SOURCES = [
  "workspace",
  "client-device",
] as const;
export type PluginScopedPlatformFileReferenceSource =
  (typeof PLUGIN_SCOPED_PLATFORM_FILE_REFERENCE_SOURCES)[number];

const referenceId = z.string().regex(PLUGIN_SCOPED_PLATFORM_REFERENCE_ID_PATTERN);

/**
 * 逐字符判断控制字符：控制字符能把 `file\n:` 之类的内容伪装成别的形状，
 * 逐字符检查同时避开安全正则本身触发 lint 的 `no-control-regex` 警告。
 */
function hasControlCharacter(value: string): boolean {
  for (const character of value) {
    const codePoint = character.codePointAt(0);
    if (codePoint === undefined) continue;
    if (codePoint <= 0x1f || (codePoint >= 0x7f && codePoint <= 0x9f)) return true;
  }
  return false;
}

export function isPluginScopedPlatformReferenceId(value: unknown): value is string {
  return typeof value === "string" && PLUGIN_SCOPED_PLATFORM_REFERENCE_ID_PATTERN.test(value);
}

/**
 * 外链放行规则：只认 http/https，返回归一化地址。
 * `javascript:`、`file:`、`data:`、`mailto:` 与相对地址都返回 null。
 */
export function resolvePluginScopedPlatformOpenUrl(value: string): string | null {
  if (value.length === 0 || value.length > PLUGIN_SCOPED_PLATFORM_URL_MAX_CHARS) return null;
  try {
    const url = new URL(value);
    const allowed: readonly string[] = PLUGIN_SCOPED_PLATFORM_OPEN_URL_PROTOCOLS;
    return allowed.includes(url.protocol) ? url.toString() : null;
  } catch {
    return null;
  }
}

/**
 * 词法归一化工作区相对路径：只做字符串判定，不触盘、不解析符号链接。
 *
 * 绝对路径、盘符、UNC、`~` 展开、任何 `..` 段与带 `:` 的段都返回 null，因此这份契约里
 * 不存在能逃出目标工作区或转换协议的路径形态。`.` 与空段被折叠。
 */
export function normalizePluginScopedPlatformRelativePath(value: unknown): string | null {
  if (typeof value !== "string") return null;
  if (value.length === 0 || value.length > PLUGIN_SCOPED_PLATFORM_RELATIVE_PATH_MAX_CHARS) {
    return null;
  }
  if (hasControlCharacter(value)) return null;
  const normalized = value.replaceAll("\\", "/");
  if (normalized.startsWith("/") || normalized.startsWith("~")) return null;
  if (/^[A-Za-z]:/u.test(normalized)) return null;
  const segments: string[] = [];
  for (const part of normalized.split("/")) {
    if (part === "" || part === ".") continue;
    // 相对路径不做上跳消解：任何 `..` 都拒绝，避免归一化顺序成为绕过点。
    if (part === "..") return null;
    if (part.includes(":")) return null;
    segments.push(part);
  }
  return segments.length === 0 ? null : segments.join("/");
}

/** 受管文件引用：插件只拿到它的不透明 id、来源与展示名，拿不到路径。 */
export const pluginScopedPlatformFileReferenceSchema = z.strictObject({
  referenceId,
  source: z.enum(PLUGIN_SCOPED_PLATFORM_FILE_REFERENCE_SOURCES),
  displayName: z
    .string()
    .trim()
    .min(1)
    .max(PLUGIN_SCOPED_PLATFORM_DISPLAY_NAME_MAX_CHARS)
    // 展示名只是文案：出现分隔符或控制字符说明它不是 Host 生成的，直接拒绝。
    .refine(
      (value) =>
        value !== "" &&
        !value.includes("/") &&
        !value.includes("\\") &&
        !hasControlCharacter(value),
      {
        message: "display name must not contain path separators or control characters",
      },
    ),
});
export type PluginScopedPlatformFileReference = z.infer<
  typeof pluginScopedPlatformFileReferenceSchema
>;

/**
 * 插件 → Host 的意图请求。
 *
 * 只有 `copy-text` 自带内容（有界文本），其余意图引用 Host 之前签发/放行的资源；
 * `select-file` 不消费引用，选择结果由 Host 反方向交付。身份、附件、工作区、设备与手势
 * 都不在请求里：它们只能由 Host 从已认证连接推导。
 */
export const pluginScopedPlatformIntentRequestSchema = z.discriminatedUnion("intent", [
  z.strictObject({
    intent: z.literal("copy-text"),
    text: z.string().min(1).max(PLUGIN_SCOPED_PLATFORM_CLIPBOARD_MAX_CHARS),
  }),
  z.strictObject({ intent: z.literal("open-url"), referenceId }),
  z.strictObject({ intent: z.literal("open-workspace-file"), referenceId }),
  z.strictObject({ intent: z.literal("select-file") }),
]);
export type PluginScopedPlatformIntentRequest = z.infer<
  typeof pluginScopedPlatformIntentRequestSchema
>;

/** 该意图是否必须引用 Host 已签发/已放行的资源。 */
export function pluginScopedPlatformIntentRequiresReference(
  intent: PluginScopedPlatformIntentKind,
): boolean {
  return intent === "open-url" || intent === "open-workspace-file";
}

/**
 * Host → 客户端的目标解析结果：只有这里才出现具体 url 或工作区相对路径，而且设备由意图与
 * 客户端共同决定（`select-file` 的设备/来源必须成对）。
 */
export const pluginScopedPlatformResolvedTargetSchema = z.union([
  z.strictObject({
    intent: z.literal("copy-text"),
    device: z.literal("client-device"),
    text: z.string().min(1).max(PLUGIN_SCOPED_PLATFORM_CLIPBOARD_MAX_CHARS),
  }),
  z.strictObject({
    intent: z.literal("open-url"),
    device: z.literal("client-device"),
    url: z
      .string()
      .max(PLUGIN_SCOPED_PLATFORM_URL_MAX_CHARS)
      .refine((value) => resolvePluginScopedPlatformOpenUrl(value) !== null, {
        message: "only approved http/https urls can be opened",
      }),
  }),
  z.strictObject({
    intent: z.literal("open-workspace-file"),
    device: z.literal("workspace-host"),
    workspaceKey: z.string().min(1).max(4_096),
    relativePath: z
      .string()
      .max(PLUGIN_SCOPED_PLATFORM_RELATIVE_PATH_MAX_CHARS)
      .refine((value) => normalizePluginScopedPlatformRelativePath(value) !== null, {
        message: "workspace file target must be a relative path inside the workspace",
      }),
  }),
  z.strictObject({
    intent: z.literal("select-file"),
    device: z.literal("workspace-host"),
    source: z.literal("workspace"),
  }),
  z.strictObject({
    intent: z.literal("select-file"),
    device: z.literal("client-device"),
    source: z.literal("client-device"),
  }),
]);
export type PluginScopedPlatformResolvedTarget = z.infer<
  typeof pluginScopedPlatformResolvedTargetSchema
>;

/** 当前客户端未提供该意图的原因；与执行期的拒绝、失败分开，便于目录直接展示。 */
export const PLUGIN_SCOPED_PLATFORM_UNAVAILABLE_REASONS = [
  "clipboard-unavailable",
  "open-url-unavailable",
  "open-workspace-file-unavailable",
  "workspace-host-requires-desktop-client",
  "file-selection-unavailable",
  "client-file-selection-unsupported",
] as const;
export type PluginScopedPlatformUnavailableReason =
  (typeof PLUGIN_SCOPED_PLATFORM_UNAVAILABLE_REASONS)[number];

/** 执行期没有执行的原因：手势、引用、目标或客户端配对不合格。 */
export const PLUGIN_SCOPED_PLATFORM_REJECTED_REASONS = [
  "intent-unsupported",
  "gesture-missing",
  "target-kind-mismatch",
  "reference-unknown",
  "reference-expired",
  "reference-scope-mismatch",
  "client-not-paired",
] as const;
export type PluginScopedPlatformRejectedReason =
  (typeof PLUGIN_SCOPED_PLATFORM_REJECTED_REASONS)[number];

/** 已经执行但回执失败的原因；只有稳定码，不带文案、路径或凭据。 */
export const PLUGIN_SCOPED_PLATFORM_FAILURE_REASONS = [
  "clipboard-write-failed",
  "open-failed",
  "file-selection-failed",
  "file-handover-failed",
] as const;
export type PluginScopedPlatformFailureReason =
  (typeof PLUGIN_SCOPED_PLATFORM_FAILURE_REASONS)[number];

/**
 * 用户取消发生在哪一步：`selection` 是选择框本身被关掉，`handover` 是客户端本机文件已选中、
 * 但授权转交没有完成（手机独有的一步）。
 */
export const PLUGIN_SCOPED_PLATFORM_CANCELLED_STAGES = ["selection", "handover"] as const;
export type PluginScopedPlatformCancelledStage =
  (typeof PLUGIN_SCOPED_PLATFORM_CANCELLED_STAGES)[number];

/**
 * 意图回执。
 *
 * - `completed` 是真实回执；`dispatched` 只证明已交给平台/系统（`openExternal` 没有完成
 *   信号），界面不得把 `dispatched` 显示成「已打开」。
 * - `selected` / `cancelled` 只属于 `select-file`；取消不是失败，也不产生引用，`handover`
 *   只出现在客户端设备选择（手机本机文件已选中但授权转交未完成）上。
 * - 失败只有稳定码，没有 detail 字段：文案、路径与客户端诊断不进入共享帧。
 */
export const pluginScopedPlatformIntentResultSchema = z.union([
  z.strictObject({ intent: z.literal("copy-text"), status: z.literal("completed") }),
  z.strictObject({ intent: z.literal("open-url"), status: z.literal("dispatched") }),
  z.strictObject({ intent: z.literal("open-workspace-file"), status: z.literal("completed") }),
  z.strictObject({
    intent: z.literal("select-file"),
    status: z.literal("selected"),
    reference: pluginScopedPlatformFileReferenceSchema,
  }),
  z.strictObject({
    intent: z.literal("select-file"),
    status: z.literal("cancelled"),
    stage: z.enum(PLUGIN_SCOPED_PLATFORM_CANCELLED_STAGES),
  }),
  z.strictObject({
    intent: z.enum(PLUGIN_SCOPED_PLATFORM_INTENT_KINDS),
    status: z.literal("unavailable"),
    reason: z.enum(PLUGIN_SCOPED_PLATFORM_UNAVAILABLE_REASONS),
  }),
  z.strictObject({
    intent: z.enum(PLUGIN_SCOPED_PLATFORM_INTENT_KINDS),
    status: z.literal("rejected"),
    reason: z.enum(PLUGIN_SCOPED_PLATFORM_REJECTED_REASONS),
  }),
  z.strictObject({
    intent: z.enum(PLUGIN_SCOPED_PLATFORM_INTENT_KINDS),
    status: z.literal("failed"),
    reason: z.enum(PLUGIN_SCOPED_PLATFORM_FAILURE_REASONS),
  }),
]);
export type PluginScopedPlatformIntentResult = z.infer<
  typeof pluginScopedPlatformIntentResultSchema
>;

/**
 * 选择结果必须与 Host 解析出的选择来源一致：桌面只交付 `workspace` 引用，配对手机只交付
 * `client-device` 引用。不一致说明引用来自别的设备、附件或作用域，按
 * `reference-scope-mismatch` 拒绝，不能把手机本机文件当成桌面工作区路径。
 */
export function pluginScopedPlatformSelectionMatchesSource(
  resolved: PluginScopedPlatformResolvedTarget,
  reference: PluginScopedPlatformFileReference,
): boolean {
  return resolved.intent === "select-file" && resolved.source === reference.source;
}

/** 能力目录里按客户端发布的一行可用性。 */
export const pluginScopedPlatformIntentAvailabilitySchema = z.union([
  z.strictObject({
    intent: z.enum(PLUGIN_SCOPED_PLATFORM_INTENT_KINDS),
    device: z.enum(PLUGIN_SCOPED_PLATFORM_INTENT_DEVICES),
    available: z.literal(true),
  }),
  z.strictObject({
    intent: z.enum(PLUGIN_SCOPED_PLATFORM_INTENT_KINDS),
    device: z.enum(PLUGIN_SCOPED_PLATFORM_INTENT_DEVICES),
    available: z.literal(false),
    reason: z.enum(PLUGIN_SCOPED_PLATFORM_UNAVAILABLE_REASONS),
  }),
]);
export type PluginScopedPlatformIntentAvailability = z.infer<
  typeof pluginScopedPlatformIntentAvailabilitySchema
>;

/** 当前客户端实际探测到的平台能力；由客户端适配器按真实实现填写，不用「调用成功」冒充。 */
export interface PluginScopedPlatformClientCapabilities {
  clientKind: PluginScopedPlatformClientKind;
  /** 客户端设备上能写剪贴板（宿主 IPC 或浏览器 Clipboard API）。 */
  clipboardText: boolean;
  /** Host 已放行的外链能在本客户端交给系统/浏览器打开。 */
  openApprovedUrl: boolean;
  /** 持有目标工作区的宿主能按系统默认应用打开工作区文件。 */
  openWorkspaceFile: boolean;
  /** 桌面：宿主原生单文件选择框，选择结果留在目标工作区。 */
  selectWorkspaceFile: boolean;
  /** 配对手机/其它客户端：本机单文件选择框 + 授权转交。 */
  selectClientFile: boolean;
}

/**
 * 按客户端发布可用性表（顺序与公开意图目录一致）。
 *
 * `open-workspace-file` 只在桌面客户端可达：手机/Web 即使身后的桌面宿主支持，也不能把
 * 「在另一台设备的屏幕上打开文件」说成可用。`select-file` 在配对手机上是客户端设备操作，
 * 待接通授权转交后才是可用；独立 Web 没有宿主工作区可写入，因此直接宣告不支持。
 */
export function resolvePluginScopedPlatformIntentAvailability(
  capabilities: PluginScopedPlatformClientCapabilities,
): PluginScopedPlatformIntentAvailability[] {
  const { clientKind } = capabilities;
  return PLUGIN_SCOPED_PLATFORM_INTENT_KINDS.map((intent) => {
    const device = PLUGIN_SCOPED_PLATFORM_INTENT_DEVICE_TABLE[clientKind][intent];
    switch (intent) {
      case "copy-text":
        return capabilities.clipboardText
          ? { available: true, device, intent }
          : { available: false, device, intent, reason: "clipboard-unavailable" };
      case "open-url":
        return capabilities.openApprovedUrl
          ? { available: true, device, intent }
          : { available: false, device, intent, reason: "open-url-unavailable" };
      case "open-workspace-file":
        if (clientKind !== "desktop") {
          return {
            available: false,
            device,
            intent,
            reason: "workspace-host-requires-desktop-client",
          };
        }
        return capabilities.openWorkspaceFile
          ? { available: true, device, intent }
          : { available: false, device, intent, reason: "open-workspace-file-unavailable" };
      case "select-file":
        if (clientKind === "desktop") {
          return capabilities.selectWorkspaceFile
            ? { available: true, device, intent }
            : { available: false, device, intent, reason: "file-selection-unavailable" };
        }
        if (clientKind === "mobile") {
          return capabilities.selectClientFile
            ? { available: true, device, intent }
            : { available: false, device, intent, reason: "file-selection-unavailable" };
        }
        return {
          available: false,
          device,
          intent,
          reason: "client-file-selection-unsupported",
        };
    }
  });
}

/** 请求帧被拒的稳定原因；`unexpected-field` 就是「插件帧不能自带目标」的诊断。 */
export const PLUGIN_SCOPED_PLATFORM_REQUEST_REJECTIONS = [
  "unknown-intent",
  "unexpected-field",
  "invalid-reference",
  "empty-text",
  "text-too-large",
  "invalid-payload",
] as const;
export type PluginScopedPlatformRequestRejection =
  (typeof PLUGIN_SCOPED_PLATFORM_REQUEST_REJECTIONS)[number];

export type PluginScopedPlatformIntentRequestParseResult =
  | { ok: true; request: PluginScopedPlatformIntentRequest }
  | { ok: false; reason: PluginScopedPlatformRequestRejection };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isKnownIntent(value: unknown): value is PluginScopedPlatformIntentKind {
  const kinds: readonly string[] = PLUGIN_SCOPED_PLATFORM_INTENT_KINDS;
  return typeof value === "string" && kinds.includes(value);
}

function classifyRequestRejection(
  input: unknown,
  error: z.ZodError,
): PluginScopedPlatformRequestRejection {
  for (const issue of error.issues) {
    if (issue.code === "unrecognized_keys") return "unexpected-field";
  }
  if (!isRecord(input)) return "invalid-payload";
  const intent = input.intent;
  if (!isKnownIntent(intent)) return "unknown-intent";
  if (intent === "copy-text") {
    const text = input.text;
    if (typeof text === "string") {
      if (text.length === 0) return "empty-text";
      if (text.length > PLUGIN_SCOPED_PLATFORM_CLIPBOARD_MAX_CHARS) return "text-too-large";
    }
    return "invalid-payload";
  }
  if (pluginScopedPlatformIntentRequiresReference(intent)) return "invalid-reference";
  return "invalid-payload";
}

/**
 * 解析插件意图请求。额外字段（`path`/`url`/`command`/`args`/`openWith`/`multiple`…）按
 * `unexpected-field` 拒绝，非不透明引用按 `invalid-reference` 拒绝，两者都不会被转交执行。
 */
export function parsePluginScopedPlatformIntentRequest(
  input: unknown,
): PluginScopedPlatformIntentRequestParseResult {
  const parsed = pluginScopedPlatformIntentRequestSchema.safeParse(input);
  if (parsed.success) return { ok: true, request: parsed.data };
  return { ok: false, reason: classifyRequestRejection(input, parsed.error) };
}

/** 读回 Host 写出的解析目标；形状或设备不合约时返回 null，由调用方丢弃该帧。 */
export function parsePluginScopedPlatformResolvedTarget(
  input: unknown,
): PluginScopedPlatformResolvedTarget | null {
  const parsed = pluginScopedPlatformResolvedTargetSchema.safeParse(input);
  return parsed.success ? parsed.data : null;
}

/** 读回意图回执；只接受本契约的稳定终态。 */
export function parsePluginScopedPlatformIntentResult(
  input: unknown,
): PluginScopedPlatformIntentResult | null {
  const parsed = pluginScopedPlatformIntentResultSchema.safeParse(input);
  return parsed.success ? parsed.data : null;
}
