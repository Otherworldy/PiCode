import type { PluginUiNode } from "@picode/plugin-sdk";
import type {
  ZCodeNativePluginHistoryRequest,
  ZCodeNativePluginHistoryResult,
  ZCodeNativePluginPanelSlot,
} from "@picode/shared";
import type { NativePluginUiInvokeHandler } from "@/native-plugin-ui/index.js";

/**
 * 原生插件会话面板的客户端契约。
 *
 * 面板是宿主派生视图：服务返回的已经是有界声明快照，客户端只保留开合、加载和失败态，
 * 不缓存授权集合、附件身份或代次。声明 `runner` 的贡献由宿主在打开时签发实例句柄，
 * 客户端拿到的只是本次快照授权的动作子集；实例失效即失效，不跨代次复用。
 */

/** 面板贡献的稳定引用：只含当次安装代次内的标识与展示标题。 */
export interface NativePluginPanelRef {
  pluginId: string;
  contributionId: string;
  title: string;
  /**
   * Host 回报的扩展点 ID：胶囊投影只取与本端挂载点相符的项，
   * 缺省即不参与投影（fail closed）。
   */
  slot?: ZCodeNativePluginPanelSlot;
  /**
   * 胶囊入口指向的正文贡献 ID（`session.capsule.body`）。
   * 只来自列举回执：入口与正文是两个不同贡献 ID，客户端不把入口自己的 ID 当成正文目标。
   * 缺省表示 Host 没有可用正文，展开时不读取快照。
   */
  bodyContributionId?: string;
}

/** 会话状态胶囊的两个扩展点 ID：与 SDK 目录及共享协议的 slot 白名单一致。 */
export const NATIVE_PLUGIN_CAPSULE_SLOTS = [
  "session.capsule.entry",
  "session.capsule.body",
] as const satisfies readonly ZCodeNativePluginPanelSlot[];
export type NativePluginCapsuleSlot = (typeof NATIVE_PLUGIN_CAPSULE_SLOTS)[number];

/** 已确认属于某个胶囊扩展点的贡献：`slot` 只来自 Host 回报，不由客户端推断。 */
export interface NativePluginCapsuleRef extends NativePluginPanelRef {
  slot: NativePluginCapsuleSlot;
}

/**
 * 按需 runner 的实例句柄：只对签发它的端口/工作区/会话有效。
 * `enabledActionIds` 是本次快照授权的动作子集，客户端不得据此之外触发调用。
 */
export interface NativePluginPanelRunnerRef {
  instanceId: string;
  enabledActionIds: readonly string[];
}

/**
 * 一次已加载快照；视树由 SDK 节点解析器校验，`actionIds` 只是声明集合，不代表授权。
 * 静态面板没有 `runner`，因此所有动作都不可触发。
 */
export interface NativePluginPanelSnapshot {
  panel: NativePluginPanelRef;
  coldHistoryAvailable?: true;
  view: PluginUiNode;
  actionIds: readonly string[];
  runner: NativePluginPanelRunnerRef | null;
}

export interface NativePluginPanelListState {
  loading: boolean;
  unavailable?: true;
  panels: NativePluginPanelRef[];
}

export interface NativePluginPanelSnapshotState {
  loading: boolean;
  snapshot: NativePluginPanelSnapshot | null;
  /**
   * `invalid-view`：宿主快照的视树没有通过 SDK 节点校验，按无权限处理，不渲染任何节点。
   * `unavailable`：宿主拒绝（未安装/未启用/未授权/会话失效）或读取失败。
   */
  status: "idle" | "invalid-view" | "loading" | "ready" | "unavailable";
}

/**
 * 面板读取与执行入口。`invoke` 只由真实用户手势触发一次：
 * 没有当前实例句柄时按稳定错误码拒绝，不发请求、不排队、不重放。
 */
export type ReadColdHistory = (
  request: ZCodeNativePluginHistoryRequest,
) => Promise<ZCodeNativePluginHistoryResult>;

export interface NativePluginPanelState extends NativePluginPanelSnapshotState {
  invoke: NativePluginUiInvokeHandler;
  readHistory?: ReadColdHistory | undefined;
}

/** 面板读取的会话目标；面板属于活会话，草稿态不读取。 */
export interface NativePluginPanelTargetInput {
  workspacePath: string;
  workspaceIdentity?: string | null;
  remoteSessionId?: string | null;
  sessionId: string | null;
  /** 未挂载入口或宿主能力不可用时不发请求。 */
  enabled: boolean;
  displayOnly?: true;
  /**
   * 列举/打开的扩展点：给出时写进 `list`／`open` 请求，缺省不发该字段
   * （Host 仍按 `session.panel` 裁决）。`invoke`／`close` 只认打开时签发的实例。
   */
  slot?: ZCodeNativePluginPanelSlot;
  /**
   * 选中消息身份（`session.message.actions`）：手势时冻结，只写进该扩展点的
   * `open`／`observe`；Host 据此重新证明这条消息属于同一会话。插件侧没有入口。
   */
  messageId?: string;
}

export interface NativePluginPanelRequestScope {
  /** `workspaceIdentity?.trim() || workspacePath`。 */
  workspaceKey: string;
  remoteSessionId: string | null;
  sessionId: string;
  /** 端口实例标识：重连后 services 换代，旧端口的结果必须丢弃。 */
  portId: number;
  /** Agent runtime/attachment 换代代次；换代后旧请求的结果必须丢弃。 */
  runtimeRevision: number;
}

export interface OpenNativePluginPanelSideTabRequest {
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
  parentSessionId: string;
  pluginId: string;
  contributionId: string;
  title: string;
}

/**
 * 侧栏 tab：开合属于本客户端，按 `parentSessionId` 作用域可见。
 * 不带 attachment、代次或授权字段——重连后由面板重新读取快照。
 */
export interface NativePluginPanelSidePaneTab {
  id: string;
  type: "native-plugin-panel";
  ownerTaskId?: string | null;
  workspaceKey?: string | null;
  openedAt?: number;
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
  parentSessionId: string;
  pluginId: string;
  contributionId: string;
  title: string;
}

/**
 * 任务行菜单里冻结的会话目标：手势那一刻的会话、工作区与展示标题。
 * 打开对话框后不再读当前选中行，也不跟随活动会话变化。
 */
export interface NativePluginSessionPanelTarget {
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
  sessionId: string;
  title?: string;
}
