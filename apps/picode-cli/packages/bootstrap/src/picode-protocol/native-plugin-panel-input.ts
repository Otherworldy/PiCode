import { PLUGIN_UI_LIMITS, type PluginUiNode } from "@picode/contracts";
import type { CommandAck, CommandEnvelope } from "@picode/shared/picode-protocol-v4";

/**
 * 会话面板的会话输入（task 4.5 的 Host 侧 admission）。
 *
 * 声明了 `submits: "session-input"` 的按钮/表单，经真实用户手势触发后不再执行贡献声明的
 * runner，而是由 Host 提交成一次 V4 `sendText`：目标会话、插件来源与正文来源都取自打开面板
 * 时签发的实例句柄和冻结声明，请求里没有会话、工作区、附件或来源字段，也不从客户端补齐。
 * 因此这里只做三件事：从冻结视图取声明路由、把正文归一成有界文本、把接纳回执收口成面板
 * 稳定状态。命令本身仍走会话自己的 admission 与 `CommandInbox`，同一 `commandId` 只写入一次。
 */

/**
 * 面板边界上的稳定码：只回答「需要用户决定」「正文无效」「越过边界后失败」「其它拒绝」，
 * 不承载会话内容、队列快照或插件私有数据。
 */
export const NATIVE_PLUGIN_PANEL_INPUT_CODES = {
  /** 暂挂队列需要用户先裁决清空/保留：面板不替用户选择。 */
  confirmationRequired: "native_panel_input_confirmation_required",
  /** 越过 Host 边界后失败（传输、admission 内部错误）：不重试。 */
  failed: "native_panel_input_failed",
  /** 正文取不到（缺字段、空串、非文本或超长）：不发起命令。 */
  invalid: "native_panel_input_invalid",
  /** 兜底拒绝码：回执没带可公开原因时不伪造原因。 */
  rejected: "native_panel_input_rejected",
} as const;

export type NativePluginPanelInputCode =
  (typeof NATIVE_PLUGIN_PANEL_INPUT_CODES)[keyof typeof NATIVE_PLUGIN_PANEL_INPUT_CODES];

/**
 * 正文来源：
 * - `field`：表单里声明的文本字段，取用户填写并归一后的值；
 * - `declared`：按钮声明的固定正文（用户点的就是这条声明文案）。
 */
export type NativePluginPanelInputRoute =
  | { kind: "declared"; text: string }
  | { kind: "field"; fieldId: string };

function readRoute(node: Extract<PluginUiNode, { type: "button" | "form" }>): NativePluginPanelInputRoute | undefined {
  if (node.submits === undefined) return undefined;
  if (node.type === "form") {
    return node.textField === undefined ? undefined : { fieldId: node.textField, kind: "field" };
  }
  return node.text === undefined ? undefined : { kind: "declared", text: node.text };
}

/**
 * 冻结视图里声明了输入路由的动作；同一动作多处引用时以第一次声明为准（与控件口径一致）。
 * 未声明的动作沿用 runner 路径，不会因为共用 `session.panel.run` 授权就变成会话输入。
 */
export function collectNativePluginPanelInputRoutes(
  view: PluginUiNode,
): ReadonlyMap<string, NativePluginPanelInputRoute> {
  const routes = new Map<string, NativePluginPanelInputRoute>();
  const visit = (node: PluginUiNode): void => {
    switch (node.type) {
      case "list":
        for (const item of node.items) visit(item);
        return;
      case "form": {
        const route = readRoute(node);
        if (route && !routes.has(node.submitAction)) routes.set(node.submitAction, route);
        return;
      }
      case "button": {
        const route = readRoute(node);
        if (route && !routes.has(node.action)) routes.set(node.action, route);
        return;
      }
      default:
        return;
    }
  };
  visit(view);
  return routes;
}

export type NativePluginPanelInputText =
  | { ok: true; text: string }
  | { ok: false; code: NativePluginPanelInputCode };

/**
 * 正文归一：按钮取声明文案，表单只接受声明文本字段的字符串取值，去掉首尾空白后非空且不超过
 * 视图文本上限。数字/布尔字段、缺字段与超长正文都按无效输入拒绝，不猜用户想发什么。
 */
export function resolveNativePluginPanelInputText(
  route: NativePluginPanelInputRoute,
  input: unknown,
): NativePluginPanelInputText {
  if (route.kind === "declared") {
    const text = route.text.trim();
    if (text.length === 0 || text.length > PLUGIN_UI_LIMITS.maxTextChars) {
      return { code: NATIVE_PLUGIN_PANEL_INPUT_CODES.invalid, ok: false };
    }
    return { ok: true, text };
  }
  const value =
    typeof input === "object" && input !== null && !Array.isArray(input)
      ? (input as Record<string, unknown>)[route.fieldId]
      : undefined;
  if (typeof value !== "string") {
    return { code: NATIVE_PLUGIN_PANEL_INPUT_CODES.invalid, ok: false };
  }
  const text = value.trim();
  if (text.length === 0 || text.length > PLUGIN_UI_LIMITS.maxTextChars) {
    return { code: NATIVE_PLUGIN_PANEL_INPUT_CODES.invalid, ok: false };
  }
  return { ok: true, text };
}

/** 面板实例派生出的来源：只带可公开的贡献身份，不是调用方可自报的字段。 */
export interface NativePluginPanelInputSource {
  contributionId: string;
  pluginId: string;
}

/**
 * 会话输入端口：接在当前 CLI 的 V4 命令入口上，因此与 PiCode 原输入同一条命令、同一份
 * admission 与 `CommandInbox`。目标会话由调用方（面板实例）给出，端口不补模型、模式或投递偏好。
 */
export interface NativePluginPanelSessionInputPort {
  submitSessionInput(request: {
    commandId: string;
    sessionId: string;
    source: NativePluginPanelInputSource;
    text: string;
  }): Promise<CommandAck>;
}

/** 面板输入命令的客户端归属：不是任何真实设备，避免被当作某台已连接客户端。 */
const PANEL_INPUT_CLIENT_ID = "plugin-panel";

/** 收口 V4 命令入口的最小依赖：网关在 Host 启动后才有实例。 */
export interface NativePluginPanelCommandGateway {
  handleCommand(rawParams: unknown): Promise<CommandAck>;
}

/**
 * 命令端口：把一次已绑定的面板手势构造成与 PiCode 原输入相同的 `sendText` 信封。
 *
 * 命令 ID 复用本次手势的 `commandId`，因此 `CommandInbox` 的既有幂等边界与面板实例的命令表
 * 对同一手势给出同一个终态；`source` 只用于投影归属，不是授权凭据，也不改变任何准入规则。
 */
export function createNativePluginPanelSessionInputPort(
  getGateway: () => NativePluginPanelCommandGateway | undefined,
): NativePluginPanelSessionInputPort {
  return {
    submitSessionInput: async ({ commandId, sessionId, source, text }) => {
      const gateway = getGateway();
      if (!gateway) throw new Error("conversation command gateway unavailable");
      const envelope: CommandEnvelope = {
        clientId: PANEL_INPUT_CLIENT_ID,
        commandId,
        issuedAt: Date.now(),
        payload: {
          source: {
            contributionId: source.contributionId,
            kind: "pluginPanel",
            pluginId: source.pluginId,
          },
          text,
        },
        sessionId,
        type: "sendText",
      };
      return gateway.handleCommand(envelope);
    },
  };
}

/** 暂挂队列（`inputRouting.mode=choice`）的两条拒绝：都要用户先在队列处裁决。 */
const CONFIRMATION_REASON_CODES: ReadonlySet<string> = new Set([
  "guard.heldQueueConfirmationStale",
  "heldQueueDispositionRequired",
]);

export type NativePluginPanelSessionInputOutcome =
  | { status: "accepted" }
  | { status: "rejected"; code: NativePluginPanelInputCode }
  | { status: "error"; code: NativePluginPanelInputCode };

/**
 * 接纳回执 → 面板稳定状态：已接纳与已收口都算写入一次；暂挂队列确认态单独回答，其余拒绝与
 * 失败各用面板自己的码，不复述 guard、队列项或内部诊断。
 */
export function nativePluginPanelSessionInputOutcome(
  ack: CommandAck,
): NativePluginPanelSessionInputOutcome {
  switch (ack.status) {
    case "accepted":
    case "duplicate":
    case "noop":
      // 同一 `commandId` 或已收口的输入：不再执行，也不当成新的写入。
      return { status: "accepted" };
    case "failed":
      return { code: NATIVE_PLUGIN_PANEL_INPUT_CODES.failed, status: "error" };
    default: {
      const reasonCode = ack.reasonCode;
      if (reasonCode !== undefined && CONFIRMATION_REASON_CODES.has(reasonCode)) {
        return { code: NATIVE_PLUGIN_PANEL_INPUT_CODES.confirmationRequired, status: "rejected" };
      }
      return { code: NATIVE_PLUGIN_PANEL_INPUT_CODES.rejected, status: "rejected" };
    }
  }
}