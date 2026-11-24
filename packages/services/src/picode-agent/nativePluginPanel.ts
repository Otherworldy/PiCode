import {
  isRemoteWorkspaceIdentity,
  zcodeNativePluginPanelTargetSchema,
  type ZCodeNativePluginPanelResult,
  type ZCodeNativePluginPanelTarget,
} from "@picode/shared";

/**
 * 原生会话面板（`session.panel` 与会话状态胶囊扩展点）的 Host 侧边界。
 *
 * 面板只读一次有界声明快照：Host 先完成该端口的附件登记，再经受信 stdio client 发一条
 * 私有帧 `nativePlugin/panel`。附件身份（attachmentId、连接代次）只能由端口 facade 写入，
 * 因此这里既不接受调用方自报的身份，也不为面板启动 Agent、runner 或 MCP 进程。
 * `list`／`open` 的 `slot` 选择器（缺省 `session.panel`）随严格 target 原样转发：
 * 白名单与扩展点裁决都在 CLI 侧，这里不新增身份入口。
 */

export const NATIVE_PLUGIN_PANEL_LOCAL_ONLY_MESSAGE =
  "Native plugin session panels are only available on the local Desktop Host";
/** target 不是 Host 期望的严格形状（含伪造的附件身份或作用域字段）。 */
export const NATIVE_PLUGIN_PANEL_INVALID_TARGET_MESSAGE =
  "Native plugin session panel target is invalid";
/** 该端口/工作区当前没有可用附件：未登记、已关闭或已换代。 */
export const NATIVE_PLUGIN_PANEL_UNAVAILABLE_MESSAGE =
  "Native plugin session panel is unavailable for this attachment";
/** 面板快照是一次有界读取，不能用默认业务超时长期占住端口。 */
export const NATIVE_PLUGIN_PANEL_REQUEST_TIMEOUT_MS = 15_000;

export interface NativePluginPanelWorkspace {
  workspacePath: string;
  workspaceIdentity?: string;
}

export type NativePluginPanelTargetResolution =
  | {
      status: "resolved";
      workspace: NativePluginPanelWorkspace;
      sessionId: string;
      operation: ZCodeNativePluginPanelTarget["operation"];
    }
  | { status: "invalid-target" }
  | { status: "unsupported-scope" };

/**
 * 先按严格 target 解析，再判作用域。
 *
 * `zcodeNativePluginPanelTargetSchema` 是 strictObject：`attachmentId`、`connectionGeneration`、
 * `workspaceKey`、`scope` 等私有帧字段一律拒绝，所以 Renderer 没法用入参冒充某个附件或远端连接。
 * 远端会话与远端 workspace 身份不在本机 Host 的原生插件范围内，直接判 `unsupported-scope`，
 * 连附件登记都不发生。`workspaceKey` 不在这里推导：帧里的 key 由 facade 按
 * `workspaceIdentity?.trim() || workspacePath` 统一重算，保持单一推导入口。
 */
export function resolveNativePluginPanelTarget(
  rawTarget: unknown,
): NativePluginPanelTargetResolution {
  const parsed = zcodeNativePluginPanelTargetSchema.safeParse(rawTarget);
  if (!parsed.success) return { status: "invalid-target" };
  const target = parsed.data;
  const identity = target.workspaceIdentity?.trim() || undefined;
  if (target.remoteSessionId || isRemoteWorkspaceIdentity(identity ?? "")) {
    return { status: "unsupported-scope" };
  }
  return {
    status: "resolved",
    workspace: {
      workspacePath: target.workspacePath,
      ...(identity ? { workspaceIdentity: identity } : {}),
    },
    sessionId: target.sessionId,
    operation: target.operation,
  };
}

/**
 * base / 远端 scoped services 的默认实现：没有端口 facade 就没有可信附件身份，
 * 入参里的任何身份字段都不可信。这里既不解析入参、也不转发任何帧，一律 fail closed。
 */
export function failClosedNativePluginSessionPanel(): Promise<ZCodeNativePluginPanelResult> {
  return Promise.reject(new Error(NATIVE_PLUGIN_PANEL_LOCAL_ONLY_MESSAGE));
}

/**
 * 把闭包注入的面板入口装到端口的 agent service 上。
 *
 * 覆盖的只有 `requestNativePluginSessionPanel` 这一个 RPC 方法，闭包里已经握有该端口的
 * facade（attachmentId、实际连接代次、dispose 状态），所以不存在“调用方传身份”的入口；
 * 其余方法与事件原样透传。
 */
export function withNativePluginSessionPanelRequest<T extends object>(
  service: T,
  requestPanel: (params: ZCodeNativePluginPanelTarget) => Promise<ZCodeNativePluginPanelResult>,
): T {
  return new Proxy(service, {
    get(target, property, receiver) {
      if (property === "requestNativePluginSessionPanel") return requestPanel;
      const value = Reflect.get(target, property, receiver) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
