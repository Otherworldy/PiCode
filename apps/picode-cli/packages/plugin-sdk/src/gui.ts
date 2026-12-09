import {
  PLUGIN_CONTRIBUTIONS_SCHEMA_VERSION,
  type PluginContribution,
  type PluginUiContribution,
} from "./contract.js";
import type { PluginUiScopeKind } from "./native-ui/catalog.js";
import type {
  PluginUiActionDeclaration,
  PluginUiBindable,
  PluginUiButtonTone,
  PluginUiCapabilitySpec,
  PluginUiFormField,
  PluginUiGapSize,
  PluginUiLocalizedText,
  PluginUiNode,
  PluginUiOpenSurfaceIntent,
  PluginUiPage,
  PluginUiScalar,
  PluginUiStateBinding,
  PluginUiStatusTone,
  PluginUiTextBindable,
} from "./native-ui/wire.js";
import type { PluginUiModelMenuContext } from "./native-ui/model-menu.js";
import { validatePluginManifest } from "./manifest.js";

/** 同包加载的 Pi Extension 可通过此 Symbol 或 `pi.gui` 取得当前插件与会话隔离句柄。 */
export const PLUGIN_GUI_HANDLE_SYMBOL = Symbol.for("picode.plugin.gui");

export interface PluginGuiFrozenContext {
  workspacePath?: string;
  workspaceIdentity?: string;
  sessionId?: string;
  filePath?: string;
  selectedText?: string;
  messageId?: string;
  toolCallId?: string;
  taskId?: string;
  modelMenu?: PluginUiModelMenuContext;
}

export type PluginGuiCallResult<T = unknown> =
  | { outcome: "ok"; data?: T }
  | { outcome: "error"; code: string; message: string }
  | { outcome: "rejected"; code: string; message: string };

export type PluginGuiCallHandler<TParams = Record<string, unknown>, TResult = unknown> = (
  params: TParams,
  context: PluginGuiFrozenContext,
) => Promise<TResult> | TResult;

export interface PluginGuiInteractionRequest {
  interactionId?: string;
  title: string;
  description?: string;
  surfaceId?: string;
  view?: PluginUiNode;
  fields?: PluginUiFormField[];
  submitTitle?: string;
  cancelTitle?: string;
}

export type PluginGuiInteractionResponse =
  | { status: "submitted"; values: Record<string, PluginUiScalar> }
  | { status: "cancelled" };

export interface PluginGuiBaseHandle {
  readonly pluginId: string;
  readonly workspaceKey: string;
  publishState(surfaceId: string, state: unknown): void;
  pushStream(streamId: string, chunk: string): void;
  clearStream(streamId: string): void;
  onCall<TParams = Record<string, unknown>, TResult = unknown>(
    method: string,
    handler: PluginGuiCallHandler<TParams, TResult>,
  ): () => void;
  openSurface(surfaceId: string, params?: Record<string, unknown>): void;
  closeSurface(surfaceId: string): void;
  /** 广播本插件工作区级轻量失效信号（不包含大正文，通知桌面与配对手机端按需重拉）。 */
  invalidateWorkspace(): void;
}

export interface PluginSessionModeRef {
  readonly pluginId: string;
  readonly modeId: string;
}

export type PluginModeChangeListener = (active: boolean, modeId: string | null) => void;

export interface PluginReviewHoldOptions {
  /** 绑定到当前插件的某个 modeId；当该模式退出时宿主自动结算此 hold。 */
  modeId?: string;
}

export type PluginConfigSource = "default" | "user" | "workspace";

export interface PluginGuiConfigSnapshot {
  values: Record<string, string | number | boolean>;
  sources: Record<string, PluginConfigSource>;
}

export interface PluginGuiModelCompleteRequest {
  providerId: string;
  modelId: string;
  prompt: string;
  system?: string;
}

export interface PluginGuiModelCompleteResult {
  text: string;
  providerId: string;
  modelId: string;
}

export type { PluginBranchState, PluginBranchView, PluginBranchWrite, PluginSnapshotJson } from "./branch-state.js";

export interface PluginToolVisibility {
  state(): { status:"ready"|"pending"; desired:readonly string[]|null } | {status:"stale_binding"|"invalid_tool"};
  set(names:readonly string[]): ReturnType<PluginToolVisibility["state"]>;
  clear(): ReturnType<PluginToolVisibility["state"]>;
}

export interface PluginGuiSessionHandle extends PluginGuiBaseHandle {
  /** Only available to an installed same-package extension in a real session; no global tool list. */
  readonly toolVisibility?: PluginToolVisibility;
  readonly branchState?: import("./branch-state.js").PluginBranchState;
  readonly sessionId: string;
  requestInteraction(
    request: PluginGuiInteractionRequest,
    signal?: AbortSignal,
  ): Promise<PluginGuiInteractionResponse>;
  /** 读取本插件在当前工作区生效的非敏感分层配置（User 默认 + Workspace 覆盖）；无需额外授权。 */
  readConfig(): Promise<PluginGuiConfigSnapshot>;
  /** 在宿主工作区文件锁内执行写入操作（与 runner 的 `workspace.files.write` 串行互斥）。 */
  withWorkspaceFileLock<T>(fn: () => Promise<T>): Promise<T>;
  /** 受同一 `app.models.complete` 工作区授权与并发/速率闸门约束的单轮文本补全。 */
  completeModel(
    request: PluginGuiModelCompleteRequest,
    signal?: AbortSignal,
  ): Promise<PluginGuiModelCompleteResult>;
  /** 读取当前会话的宿主权威插件模式（可能属于自身、其他插件或 null）。 */
  getActiveMode(): PluginSessionModeRef | null;
  /** 订阅本插件模式的激活/退出变化；仅本插件模式激活时 `active === true`。 */
  onModeChange(listener: PluginModeChangeListener): () => void;
  /** 受控请求切换自身声明的模式，或传 null 退出自身当前激活的模式。 */
  requestModeChange(modeId: string | null): Promise<boolean>;
  /** 申请非阻塞审查挂起：模型本轮结束后 turnHeader 保持 running，直至显式结算或中断。 */
  beginReviewHold(holdId: string, options?: PluginReviewHoldOptions): void;
  /** 结算指定审查挂起；重复调用为幂等 noop。 */
  settleReviewHold(holdId: string): void;
}

export interface PluginGuiWorkspaceHandle extends PluginGuiBaseHandle {
  readonly scope: "app" | "workspace";
}

/** 从 Pi ExtensionAPI 读取当前插件包隔离的 GUI 通信句柄。 */
export function getPluginGui(pi: unknown): PluginGuiSessionHandle | undefined {
  if (!pi || (typeof pi !== "object" && typeof pi !== "function")) return undefined;
  const record = pi as Record<PropertyKey, unknown>;
  const handle = record[PLUGIN_GUI_HANDLE_SYMBOL] ?? record.gui;
  if (!handle || typeof handle !== "object") return undefined;
  return handle as PluginGuiSessionHandle;
}

/** 构造动态状态绑定表达式 `{ $bind, fallback? }`。 */
export function bind<T = unknown>(path: string, fallback?: T): PluginUiStateBinding<T> {
  return fallback !== undefined ? { $bind: path, fallback } : { $bind: path };
}

/** 声明式原生视图构造器：返回可直接写入清单的 JSON 节点对象。 */
export const ui = {
  text(text: PluginUiTextBindable, opts?: { tone?: "default" | "subtle" | "mono"; when?: PluginUiStateBinding<boolean> }): PluginUiNode {
    return { type: "text", text, ...opts };
  },
  status(label: PluginUiTextBindable, opts?: { tone?: PluginUiBindable<PluginUiStatusTone>; when?: PluginUiStateBinding<boolean> }): PluginUiNode {
    return { type: "status", label, ...opts };
  },
  badge(label: PluginUiTextBindable, opts?: { tone?: PluginUiBindable<PluginUiStatusTone>; when?: PluginUiStateBinding<boolean> }): PluginUiNode {
    return { type: "badge", label, ...opts };
  },
  row(children: PluginUiNode[], opts?: { gap?: PluginUiGapSize; wrap?: boolean; when?: PluginUiStateBinding<boolean> }): PluginUiNode {
    return { type: "row", children, ...opts };
  },
  column(children: PluginUiNode[], opts?: { gap?: PluginUiGapSize; wrap?: boolean; when?: PluginUiStateBinding<boolean> }): PluginUiNode {
    return { type: "column", children, ...opts };
  },
  list(items: PluginUiNode[], opts?: { when?: PluginUiStateBinding<boolean> }): PluginUiNode {
    return { type: "list", items, ...opts };
  },
  each(
    each: PluginUiStateBinding<unknown[]>,
    template: PluginUiNode,
    opts?: { itemAs?: string; emptyText?: PluginUiLocalizedText; when?: PluginUiStateBinding<boolean> },
  ): PluginUiNode {
    return { type: "list", each, template, ...opts };
  },
  table(columns: PluginUiLocalizedText[], rows: PluginUiBindable<string[][]>, opts?: { when?: PluginUiStateBinding<boolean> }): PluginUiNode {
    return { type: "table", columns, rows, ...opts };
  },
  log(
    streamIdOrLines: PluginUiBindable<string> | string[],
    opts?: { maxLines?: number; when?: PluginUiStateBinding<boolean> },
  ): PluginUiNode {
    if (Array.isArray(streamIdOrLines)) {
      return { type: "log", lines: streamIdOrLines, ...(opts?.when ? { when: opts.when } : {}) };
    }
    return { type: "log", streamId: streamIdOrLines, ...opts };
  },
  form(
    fields: PluginUiFormField[],
    submitAction: string,
    opts?: { submitTitle?: PluginUiLocalizedText; submits?: "session-input"; textField?: string; when?: PluginUiStateBinding<boolean> },
  ): PluginUiNode {
    return { type: "form", fields, submitAction, ...opts };
  },
  button(
    title: PluginUiTextBindable,
    actionOrOpen: string | PluginUiOpenSurfaceIntent,
    opts?: {
      tone?: PluginUiButtonTone;
      active?: PluginUiBindable<boolean>;
      disabled?: PluginUiBindable<boolean>;
      params?: Record<string, PluginUiBindable<PluginUiScalar>>;
      openSurface?: PluginUiOpenSurfaceIntent;
      when?: PluginUiStateBinding<boolean>;
    },
  ): PluginUiNode {
    if (typeof actionOrOpen === "string") {
      return { type: "button", title, action: actionOrOpen, ...opts };
    }
    return {
      type: "button",
      title,
      action: actionOrOpen.surfaceId,
      openSurface: actionOrOpen,
      ...opts,
    };
  },
} as const;

export interface DefinePluginGuiSurfaceInput extends Pick<
  PluginUiContribution, "initialStateActionId" | "confirmActionId" | "configuredModel" | "hostSessionContext" | "contextReferenceVersion"
> {
  id: string;
  slot: string;
  scope: PluginUiScopeKind;
  title?: string;
  titleI18n?: Record<string, string>;
  icon?: string;
  badge?: PluginUiBindable<string>;
  activateOnWorkspace?:string;
  commandId?:string;
  shortcut?: string;
  targetSurfaceId?: string;
  toolNames?: string[];
  surfaceId?: string;
  runner?: string;
  required?: boolean;
  actions?: PluginUiActionDeclaration[];
  capabilities?: PluginUiCapabilitySpec[];
  subscriptions?: string[];
  view?: PluginUiNode;
  page?: PluginUiPage;
  fallback?: { renderer: "native"; view: PluginUiNode } | { renderer: "page"; page: PluginUiPage };
}

export interface DefinePluginGuiInput {
  piExtensions?: string[];
  surfaces: DefinePluginGuiSurfaceInput[];
  extraContributions?: PluginContribution[];
}

export interface DefinedPluginGuiManifestFragment {
  piExtensions?: string[];
  contributions: {
    schemaVersion: typeof PLUGIN_CONTRIBUTIONS_SCHEMA_VERSION;
    entries: Array<Record<string, unknown>>;
  };
}

/** 编译作者侧 GUI 表面声明为标准 `.picode-plugin/plugin.json` 清单片段并立即校验。 */
export function definePluginGui(input: DefinePluginGuiInput): DefinedPluginGuiManifestFragment {
  const entries: Array<Record<string, unknown>> = input.surfaces.map((surface) => ({
    id: surface.id,
    kind: "ui",
    version: 1,
    slot: surface.slot,
    scope: surface.scope,
    ...(surface.required === false ? { required: false } : {}),
    ...(surface.title !== undefined ? { title: surface.title } : {}),
    ...(surface.titleI18n !== undefined ? { titleI18n: surface.titleI18n } : {}),
    ...(surface.icon !== undefined ? { icon: surface.icon } : {}),
    ...(surface.badge !== undefined ? { badge: surface.badge } : {}),
    ...(surface.activateOnWorkspace!==undefined?{activateOnWorkspace:surface.activateOnWorkspace}:{}),
    ...(surface.commandId!==undefined?{commandId:surface.commandId}:{}),
    ...(surface.shortcut !== undefined ? { shortcut: surface.shortcut } : {}),
    ...(surface.targetSurfaceId !== undefined ? { targetSurfaceId: surface.targetSurfaceId } : {}),
    // 必须保留显式值：丢弃字段会跳过清单校验，并改变模型确认或会话绑定的语义。
    ...(surface.confirmActionId !== undefined ? { confirmActionId: surface.confirmActionId } : {}),
    ...(surface.configuredModel !== undefined ? { configuredModel: surface.configuredModel } : {}),
    ...(surface.initialStateActionId !== undefined ? { initialStateActionId: surface.initialStateActionId } : {}),
    ...(surface.contextReferenceVersion !== undefined ? { contextReferenceVersion: surface.contextReferenceVersion } : {}),
    ...(surface.hostSessionContext !== undefined ? { hostSessionContext: surface.hostSessionContext } : {}),
    ...(surface.toolNames !== undefined ? { toolNames: surface.toolNames } : {}),
    ...(surface.surfaceId !== undefined ? { surfaceId: surface.surfaceId } : {}),
    ...(surface.runner !== undefined ? { runner: surface.runner } : {}),
    ...(surface.actions !== undefined ? { actions: surface.actions } : {}),
    ...(surface.capabilities !== undefined ? { capabilities: surface.capabilities } : {}),
    ...(surface.subscriptions !== undefined ? { subscriptions: surface.subscriptions } : {}),
    ...(surface.page
      ? { renderer: "page", page: surface.page }
      : { renderer: "native", view: surface.view }),
    ...(surface.fallback !== undefined ? { fallback: surface.fallback } : {}),
  }));
  for (const extra of input.extraContributions ?? []) {
    entries.push(extra as unknown as Record<string, unknown>);
  }
  const fragment: DefinedPluginGuiManifestFragment = {
    ...(input.piExtensions ? { piExtensions: [...input.piExtensions] } : {}),
    contributions: {
      schemaVersion: PLUGIN_CONTRIBUTIONS_SCHEMA_VERSION,
      entries,
    },
  };
  const checked = validatePluginManifest(fragment);
  const errors = checked.issues.filter((issue) => issue.severity === "error");
  if (errors.length > 0) {
    throw new Error(`Invalid definePluginGui declaration: ${errors.map((e) => e.message).join("; ")}`);
  }
  return fragment;
}

export function definePluginManifest<T extends { name: string; version: string }>(
  meta: T & DefinePluginGuiInput,
): Omit<T, keyof DefinePluginGuiInput> & DefinedPluginGuiManifestFragment {
  const { piExtensions, surfaces, extraContributions, ...rest } = meta;
  const fragment = definePluginGui({ piExtensions, surfaces, extraContributions });
  return { ...(rest as Omit<T, keyof DefinePluginGuiInput>), ...fragment };
}

export type PluginUiContributionSnapshot = PluginUiContribution;
