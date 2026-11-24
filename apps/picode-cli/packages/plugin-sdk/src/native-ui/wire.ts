import type { PluginUiAccess, PluginUiRendererKind, PluginUiScopeKind } from "./catalog.js";

/**
 * 原生 UI 的动作/能力/事件类型契约。
 * 这里只定义有界的形状与寻址方式；领域 DTO 与输入输出 schema 由后续任务按已有服务投影，
 * 不在此处提前发明。
 */

/** 一次调用/订阅绑定到的作用域。ID 由宿主签发，插件不能靠请求参数扩大范围。 */
export interface PluginUiScope {
  kind: PluginUiScopeKind;
  /** workspace identity（`workspaceIdentity ?? workspacePath`），跨端路由与隔离的键。 */
  workspaceKey?: string;
  sessionId?: string;
  /** 用户选中的资源引用（`resource` 作用域）。 */
  resourceRef?: string;
}

/** 清单声明的动作；执行由宿主按 `requires` 再授权，插件不能自报能力。 */
export interface PluginUiActionDeclaration {
  id: string;
  title: string;
  access: PluginUiAccess;
  /** 本贡献声明的 capability id；空数组表示纯导航/展示动作。 */
  requires: string[];
  /** 需要真实用户手势；页面不能转交或批量执行。 */
  gesture?: boolean;
}

export interface PluginUiActionRequest {
  /** 跨断线重试沿用同一 commandId；由宿主在 owner 幂等边界保存终态。 */
  commandId: string;
  pluginId: string;
  contributionId: string;
  actionId: string;
  scope: PluginUiScope;
  /** 动作载荷；字段语义随对应 capability 的 schema 发布。 */
  input?: unknown;
}

export type PluginUiActionStatus = "ok" | "error" | "rejected";

export interface PluginUiActionResult {
  commandId: string;
  status: PluginUiActionStatus;
  /** 稳定错误码；不承载内容正文、凭据或本地路径。 */
  code?: string;
  retryable?: boolean;
  output?: unknown;
}

export interface PluginUiEventSubscription {
  eventId: string;
  scope: PluginUiScope;
}

export interface PluginUiEventFrame {
  eventId: string;
  scope: PluginUiScope;
  /** 绑定/订阅代次；代次变化的迟到帧必须丢弃。 */
  generation: number;
  sequence: number;
  payload?: unknown;
}

export const PLUGIN_UI_NODE_TYPES = [
  "text",
  "status",
  "list",
  "table",
  "log",
  "form",
  "button",
] as const;

export type PluginUiNodeType = (typeof PLUGIN_UI_NODE_TYPES)[number];

export type PluginUiStatusTone = "neutral" | "info" | "warning" | "danger";

export type PluginUiFieldType = "text" | "number" | "boolean";

export interface PluginUiFormField {
  id: string;
  title: string;
  type?: PluginUiFieldType;
}

/**
 * 会话输入路由标记（task 4.5）：该连接点由用户手势把正文提交成一次会话输入，
 * 而不是执行贡献声明的 runner。仍是 `session.panel.run` 授权的写动作，不新增能力。
 */
export const PLUGIN_UI_SESSION_INPUT_SUBMIT = "session-input" as const;
export type PluginUiSessionInputSubmit = typeof PLUGIN_UI_SESSION_INPUT_SUBMIT;

/** 宿主组件渲染器的有界节点：列表、表格、状态、日志、表单、按钮。 */
export type PluginUiNode =
  | { type: "text"; text: string }
  | { type: "status"; label: string; tone?: PluginUiStatusTone }
  | { type: "list"; items: PluginUiNode[] }
  | { type: "table"; columns: string[]; rows: string[][] }
  | { type: "log"; lines: string[] }
  | {
      type: "form";
      fields: PluginUiFormField[];
      submitAction: string;
      /** 声明后，提交不是调用 runner，而是把正文发给会话。 */
      submits?: PluginUiSessionInputSubmit;
      /** `submits` 时必须声明：作为正文的 `text` 字段 ID。 */
      textField?: string;
    }
  | {
      type: "button";
      title: string;
      action: string;
      /** 声明后，点击不是调用 runner，而是把 `text` 作为一条会话输入提交。 */
      submits?: PluginUiSessionInputSubmit;
      /** 将声明文本加入当前输入草稿，等用户发送时才提交。 */
      adds?: "composer-context";
      /** 声明提交或添加输入上下文时，必须提供固定正文。 */
      text?: string;
    };

export interface PluginUiPage {
  /** 插件根内、只用 `/` 分隔的相对 `.html` 入口。 */
  entry: string;
}

/** 一个渲染器声明。两种渲染器共用同一份作用域、动作与事件引用。 */
export type PluginUiRendererDeclaration =
  | { renderer: "native"; view: PluginUiNode }
  | { renderer: "page"; page: PluginUiPage };

export function isPluginUiRenderer(value: unknown): value is PluginUiRendererKind {
  return value === "native" || value === "page";
}
