/**
 * 原生插件 GUI 目录：公开挂载点（slot）、容器分类、宿主能力与事件 ID 的唯一来源。
 *
 * 契约与可用性是两个维度：
 * - `contractVersion`：该 ID 的语义版本，随 SDK 追加式演进；已发布 ID 的不兼容语义换新 ID。
 * - `supported`：宿主当前是否真的实现并挂载。
 */

import { PLUGIN_GIT_READ_CAPABILITY } from "../workspace/git-read.js";
import { PLUGIN_TOOL_INTERACTION_RESPOND, PLUGIN_TOOL_INTERACTION_IMAGES } from "../tool-interaction-ids.js";

/** 原生 UI 契约版本（清单 `entries` 中 `kind: "ui"` 的 envelope 语义）。 */
export const PLUGIN_UI_CONTRACT_VERSION = 1;
/** 清单贡献 kind。顶层 `ui.surfaces`（MCP Apps 面板）是另一条互不影响的声明。 */
export const PLUGIN_UI_KIND = "ui";
/** 宿主当前识别的 `kind: "ui"` 版本。更高版本只接受显式降级项。 */
export const PLUGIN_UI_KIND_VERSION = 1;

/** 授权/绑定作用域：应用、工作区、会话、用户选中的资源。 */
export const PLUGIN_UI_SCOPE_KINDS = ["app", "workspace", "session", "resource"] as const;
export type PluginUiScopeKind = (typeof PLUGIN_UI_SCOPE_KINDS)[number];

/** 两种渲染器：宿主组件树与包内隔离页面。 */
export const PLUGIN_UI_RENDERER_KINDS = ["native", "page"] as const;
export type PluginUiRendererKind = (typeof PLUGIN_UI_RENDERER_KINDS)[number];

/** 四类前端通用容器：面板、区块/卡片、轻量触发项、@ 上下文源。 */
export const PLUGIN_UI_CONTAINER_KINDS = ["panel", "section", "action", "mention"] as const;
export type PluginUiContainerKind = (typeof PLUGIN_UI_CONTAINER_KINDS)[number];

export type PluginUiAccess = "read" | "write";

export interface PluginUiSlotDescriptor {
  id: string;
  contractVersion: number;
  container: PluginUiContainerKind;
  /** 该位置当前是否有宿主实现并挂载。 */
  supported: boolean;
  scopes: PluginUiScopeKind[];
  renderers: PluginUiRendererKind[];
}

export interface PluginUiCapabilityDescriptor {
  id: string;
  contractVersion: number;
  supported: boolean;
  scope: PluginUiScopeKind;
  access: PluginUiAccess;
}

export interface PluginUiEventDescriptor {
  id: string;
  contractVersion: number;
  supported: boolean;
  scope: PluginUiScopeKind;
}

export interface PluginUiCatalog {
  kind: typeof PLUGIN_UI_KIND;
  kindVersion: number;
  contractVersion: number;
  slots: PluginUiSlotDescriptor[];
  capabilities: PluginUiCapabilityDescriptor[];
  events: PluginUiEventDescriptor[];
}

export const PLUGIN_UI_PROJECTS_LIST_CAPABILITY = "projects.list";
export const PLUGIN_UI_PLUGIN_SETTINGS_READ_CAPABILITY = "plugin.settings.read";
export const PLUGIN_UI_PLUGIN_SETTINGS_WRITE_CAPABILITY = "plugin.settings.write";
export const PLUGIN_UI_PLUGIN_CONFIG_READ_CAPABILITY = "plugin.config.read";
export const PLUGIN_UI_PLUGIN_CONFIG_WRITE_CAPABILITY = "plugin.config.write";
export const PLUGIN_UI_SESSION_PANEL_RUN_CAPABILITY = "session.panel.run";
export const PLUGIN_UI_SETTINGS_SECTION_VIEW_CAPABILITY = "settings.section.view";
export const PLUGIN_UI_SETTINGS_SECTION_RUN_CAPABILITY = "settings.section.run";
export const PLUGIN_UI_APP_MODELS_READ_CAPABILITY = "app.models.read";
export const PLUGIN_UI_APP_MODELS_COMPLETE_CAPABILITY = "app.models.complete";
export const PLUGIN_UI_WORKSPACE_SECTION_VIEW_CAPABILITY = "workspace.section.view";
export const PLUGIN_UI_WORKSPACE_SECTION_RUN_CAPABILITY = "workspace.section.run";
export const PLUGIN_UI_WORKSPACE_FILES_READ_CAPABILITY = "workspace.files.read";
export const PLUGIN_UI_WORKSPACE_FILES_WRITE_CAPABILITY = "workspace.files.write";
export const PLUGIN_UI_WORKSPACE_AUTOMATIONS_READ_CAPABILITY = "workspace.automations.read";
export const PLUGIN_UI_PLATFORM_SELECT_FILE_CAPABILITY = "platform.select-file";
export const PLUGIN_UI_PLATFORM_OPEN_WORKSPACE_FILE_CAPABILITY = "platform.open-workspace-file";
export const PLUGIN_UI_PLATFORM_COPY_TEXT_CAPABILITY = "platform.copy-text";
export const PLUGIN_UI_PLATFORM_UNTRUSTED_HTML_PREVIEW_CAPABILITY =
  "platform.untrusted-html-preview";

export * from "../tool-interaction-ids.js";

export const PLUGIN_UI_SESSION_ATTACHMENT_METADATA_CAPABILITY = "session.attachments.metadata";
export const PLUGIN_UI_SESSION_ATTACHMENT_PREVIEW_CAPABILITY = "session.attachments.preview";
export const PLUGIN_UI_SESSION_ATTACHMENT_BYTES_CAPABILITY = "session.attachments.bytes";
export const PLUGIN_UI_SESSION_TOOL_METADATA_CAPABILITY = "session.tools.metadata";
export const PLUGIN_UI_SESSION_TOOL_INPUT_CAPABILITY = "session.tools.input";
export const PLUGIN_UI_SESSION_TOOL_RESULT_CAPABILITY = "session.tools.result";
export const PLUGIN_UI_SESSION_SELECTION_READ_CAPABILITY = "session.selection.read";

export const PLUGIN_UI_SESSION_CONTENT_CAPABILITY_IDS = [
  PLUGIN_UI_SESSION_ATTACHMENT_METADATA_CAPABILITY,
  PLUGIN_UI_SESSION_ATTACHMENT_PREVIEW_CAPABILITY,
  PLUGIN_UI_SESSION_ATTACHMENT_BYTES_CAPABILITY,
  PLUGIN_UI_SESSION_TOOL_METADATA_CAPABILITY,
  PLUGIN_UI_SESSION_TOOL_INPUT_CAPABILITY,
  PLUGIN_UI_SESSION_TOOL_RESULT_CAPABILITY,
] as const;

type SlotSource = Pick<PluginUiSlotDescriptor, "container" | "id" | "renderers" | "scopes"> & {
  supported?: true;
};

const PANEL_RENDERERS: PluginUiRendererKind[] = ["native", "page"];
const SECTION_RENDERERS: PluginUiRendererKind[] = ["native", "page"];
const NATIVE_ONLY: PluginUiRendererKind[] = ["native"];

/**
 * 覆盖 PiCode 8 大界面区域的统一挂载点目录。
 * 面板与区块/卡片容器全部支持 `native` 与隔离 `page`；轻量触发项、徽章与 `@` 引用源仅允许 `native`。
 */
const SLOT_SOURCES: readonly SlotSource[] = [
  // 1. 完整面板容器（PluginPaneHost：支持 native + page）
  { id: "app.mainView", container: "panel", renderers: PANEL_RENDERERS, scopes: ["app"], supported: true },
  { id: "workspace.sidePane.tab", container: "panel", renderers: PANEL_RENDERERS, scopes: ["workspace", "session"], supported: true },
  { id: "workspace.bottomPane.tab", container: "panel", renderers: PANEL_RENDERERS, scopes: ["workspace", "session"], supported: true },
  { id: "app.dialog", container: "panel", renderers: PANEL_RENDERERS, scopes: ["app", "workspace", "session"], supported: true },
  { id: "settings.tab", container: "panel", renderers: PANEL_RENDERERS, scopes: ["app", "workspace"], supported: true },

  // 2. 嵌入式区块与卡片容器（PluginSectionHost：支持 native + page）
  { id: "session.capsule.section", container: "section", renderers: SECTION_RENDERERS, scopes: ["session"], supported: true },
  { id: "session.header", container: "section", renderers: SECTION_RENDERERS, scopes: ["session"], supported: true },
  { id: "session.tool.renderer", container: "section", renderers: SECTION_RENDERERS, scopes: ["session", "resource"], supported: true },
  { id: "session.inline", container: "section", renderers: SECTION_RENDERERS, scopes: ["session"], supported: true },
  { id: "session.interaction", container: "section", renderers: SECTION_RENDERERS, scopes: ["session"], supported: true },
  { id: "session.composer.above", container: "section", renderers: SECTION_RENDERERS, scopes: ["session"], supported: true },
  { id: "workspace.git.actions", container: "section", renderers: SECTION_RENDERERS, scopes: ["workspace"], supported: true },
  { id: "workspace.files.actions", container: "section", renderers: SECTION_RENDERERS, scopes: ["workspace", "resource"], supported: true },
  { id: "settings.section", container: "section", renderers: SECTION_RENDERERS, scopes: ["app", "workspace"], supported: true },

  // 3. 轻量触发与徽章原语（PluginActionItems：仅限 native，严禁 page iframe）
  { id: "app.sidebar.nav", container: "action", renderers: NATIVE_ONLY, scopes: ["app"], supported: true },
  { id: "app.commandPalette", container: "action", renderers: NATIVE_ONLY, scopes: ["app", "workspace", "session"], supported: true },
  { id: "workspace.header.actions", container: "action", renderers: NATIVE_ONLY, scopes: ["workspace", "session"], supported: true },
  { id: "workspace.menu", container: "action", renderers: NATIVE_ONLY, scopes: ["workspace"], supported: true },
  { id: "session.menu", container: "action", renderers: NATIVE_ONLY, scopes: ["workspace", "session"], supported: true },
  { id: "session.row.badge", container: "action", renderers: NATIVE_ONLY, scopes: ["workspace", "session"], supported: true },
  { id: "workspace.files.menu", container: "action", renderers: NATIVE_ONLY, scopes: ["workspace", "resource"], supported: true },
  { id: "session.capsule.badge", container: "action", renderers: NATIVE_ONLY, scopes: ["session"], supported: true },
  { id: "session.tool.actions", container: "action", renderers: NATIVE_ONLY, scopes: ["session", "resource"], supported: true },
  { id: "session.message.actions", container: "action", renderers: NATIVE_ONLY, scopes: ["session", "resource"], supported: true },
  { id: "session.selection.actions", container: "action", renderers: NATIVE_ONLY, scopes: ["session", "resource"], supported: true },
  { id: "session.composer.toolbar", container: "action", renderers: NATIVE_ONLY, scopes: ["session"], supported: true },
  { id: "session.composer.actionMenu", container: "action", renderers: NATIVE_ONLY, scopes: ["session"], supported: true },
  { id: "session.composer.modelMenu", container: "action", renderers: NATIVE_ONLY, scopes: ["workspace", "session"], supported: true },
  { id: "session.composer.modelPopup", container: "action", renderers: NATIVE_ONLY, scopes: ["workspace", "session"], supported: true },
  { id: "session.composer.footer", container: "action", renderers: NATIVE_ONLY, scopes: ["session"], supported: true },

  // 4. 输入上下文源（PluginMentionHost：仅限 native）
  { id: "session.composer.contextProvider", container: "mention", renderers: NATIVE_ONLY, scopes: ["session", "workspace"], supported: true },
];

type CapabilitySource = Pick<PluginUiCapabilityDescriptor, "access" | "id" | "scope"> & {
  supported?: true;
};

/** 宿主领域能力授权 ID；插件自通信（state/stream/call）不需要在此发明专属业务权限。 */
export const PLUGIN_UI_SESSION_STATUS_READ = "session.status.read";
export const PLUGIN_UI_SESSION_STATUS_CHANGED = "session.status.changed";

const CAPABILITY_SOURCES: readonly CapabilitySource[] = [
  { access: "read", id: "app.client.read", scope: "app", supported: true },
  { access: "read", id: PLUGIN_UI_APP_MODELS_READ_CAPABILITY, scope: "app", supported: true },
  { access: "write", id: PLUGIN_UI_APP_MODELS_COMPLETE_CAPABILITY, scope: "workspace", supported: true },
  { access: "read", id: "app.settings.read", scope: "app", supported: true },
  { access: "write", id: "app.settings.write", scope: "app", supported: true },
  { access: "read", id: PLUGIN_UI_SETTINGS_SECTION_VIEW_CAPABILITY, scope: "app", supported: true },
  { access: "write", id: PLUGIN_UI_SETTINGS_SECTION_RUN_CAPABILITY, scope: "app", supported: true },
  { access:"read",id:"navigation.open",scope:"workspace",supported:true },
  { access:"write",id:"workspace.automations.runNow",scope:"workspace",supported:true },
  { access: "read", id: "projects.read", scope: "workspace", supported: true },
  { access: "read", id: PLUGIN_UI_PROJECTS_LIST_CAPABILITY, scope: "workspace", supported: true },
  { access: "read", id: PLUGIN_UI_WORKSPACE_FILES_READ_CAPABILITY, scope: "workspace", supported: true },
  { access: "write", id: PLUGIN_UI_WORKSPACE_FILES_WRITE_CAPABILITY, scope: "workspace", supported: true },
  { access: "read", id: PLUGIN_UI_WORKSPACE_AUTOMATIONS_READ_CAPABILITY, scope: "workspace", supported: true },
  { access: "read", id: PLUGIN_UI_WORKSPACE_SECTION_VIEW_CAPABILITY, scope: "workspace", supported: true },
  { access: "write", id: PLUGIN_UI_WORKSPACE_SECTION_RUN_CAPABILITY, scope: "workspace", supported: true },
  { access: "read", id: PLUGIN_GIT_READ_CAPABILITY, scope: "workspace", supported: true },
  { access: "read", id: PLUGIN_UI_PLATFORM_SELECT_FILE_CAPABILITY, scope: "workspace", supported: true },
  { access: "read", id: PLUGIN_UI_PLATFORM_OPEN_WORKSPACE_FILE_CAPABILITY, scope: "workspace", supported: true },
  { access: "read", id: PLUGIN_UI_PLATFORM_COPY_TEXT_CAPABILITY, scope: "app", supported: true },
  { access: "read", id: PLUGIN_UI_PLATFORM_UNTRUSTED_HTML_PREVIEW_CAPABILITY, scope: "workspace", supported: true },
  { access: "read", id: PLUGIN_UI_PLUGIN_SETTINGS_READ_CAPABILITY, scope: "workspace", supported: true },
  { access: "write", id: PLUGIN_UI_PLUGIN_SETTINGS_WRITE_CAPABILITY, scope: "workspace", supported: true },
  { access: "read", id: PLUGIN_UI_PLUGIN_CONFIG_READ_CAPABILITY, scope: "workspace", supported: true },
  { access: "write", id: PLUGIN_UI_PLUGIN_CONFIG_WRITE_CAPABILITY, scope: "workspace", supported: true },
  { access: "read", id: "workspace.selection.read", scope: "resource", supported: true },
  { access: "read", id: "session.list", scope: "workspace", supported: true },
  { access: "write", id: "session.create", scope: "workspace" },
  // 执行与恢复为同一发布单元；只有完成双端和重启验收后才宣告支持。
  { access:"read", id:"plugin.decisions.read", scope:"workspace", supported:true },
  { access:"write", id:"plugin.decisions.write", scope:"workspace", supported:true },
  { access:"write", id:"session.execution.create",scope:"workspace",supported:true },
  { access:"write", id:"session.execution.bind",scope:"workspace",supported:true },
  { access:"write", id:"session.execution.submit",scope:"workspace",supported:true },
  { access:"read", id:"session.execution.read",scope:"workspace",supported:true },
  { access:"write", id:"session.execution.cancel",scope:"workspace",supported:true },
  { access: "write", id: "session.rename", scope: "session", supported: true },
  { access: "write", id: "session.pin", scope: "session", supported: true },
  { access: "write", id: "session.unread", scope: "session", supported: true },
  { access: "write", id: "session.archive", scope: "session", supported: true },
  { access: "write", id: "session.deleteArchived", scope: "session", supported: true },
  { access: "read", id: PLUGIN_UI_SESSION_STATUS_READ, scope: "session", supported: true },
  { access: "read", id: "session.read", scope: "session", supported: true },
  // Recognized by install review, but not available until the full call-bound route is installed.
  { access: "write", id: PLUGIN_TOOL_INTERACTION_RESPOND, scope: "session", supported:true },
  { access: "write", id: PLUGIN_TOOL_INTERACTION_IMAGES, scope: "session", supported:true },
  { access: "read", id: PLUGIN_UI_SESSION_ATTACHMENT_METADATA_CAPABILITY, scope: "session", supported: true },
  { access: "read", id: PLUGIN_UI_SESSION_ATTACHMENT_PREVIEW_CAPABILITY, scope: "session", supported: true },
  { access: "read", id: PLUGIN_UI_SESSION_ATTACHMENT_BYTES_CAPABILITY, scope: "session", supported: true },
  { access: "read", id: PLUGIN_UI_SESSION_TOOL_METADATA_CAPABILITY, scope: "session", supported: true },
  { access: "read", id: PLUGIN_UI_SESSION_TOOL_INPUT_CAPABILITY, scope: "session", supported: true },
  { access: "read", id: PLUGIN_UI_SESSION_TOOL_RESULT_CAPABILITY, scope: "session", supported: true },
  { access: "read", id: PLUGIN_UI_SESSION_SELECTION_READ_CAPABILITY, scope: "session", supported: true },
  { access: "read", id: "session.panel.view", scope: "session", supported: true },
  { access: "write", id: PLUGIN_UI_SESSION_PANEL_RUN_CAPABILITY, scope: "session", supported: true },
  { access: "write", id: "session.input", scope: "session", supported: true },
];

export const PLUGIN_UI_SESSION_HISTORY_CHANGED_EVENT = "session.history.changed";

const EVENT_SOURCES: readonly (Pick<PluginUiEventDescriptor, "id" | "scope"> & {
  supported?: true;
})[] = [
  { id: "app.settings.changed", scope: "app", supported: true },
  { id: PLUGIN_UI_SESSION_STATUS_CHANGED, scope: "session", supported: true },
  { id: PLUGIN_UI_SESSION_HISTORY_CHANGED_EVENT, scope: "session", supported: true },
  { id: "workspace.changed", scope: "workspace", supported: true },
  { id: "workspace.files.changed", scope: "workspace", supported:true },
  { id: "workspace.automations.changed", scope: "workspace", supported: true },
  { id: "projects.changed", scope: "workspace", supported: true },
  { id: "plugin.settings.changed", scope: "workspace", supported: true },
];

/** 生成机器可读目录：每次返回独立副本，调用方修改不会污染单例。 */
export function buildPluginUiCatalog(): PluginUiCatalog {
  return {
    capabilities: CAPABILITY_SOURCES.map((source) => ({
      ...source,
      contractVersion: PLUGIN_UI_CONTRACT_VERSION,
      supported: source.supported ?? false,
    })),
    contractVersion: PLUGIN_UI_CONTRACT_VERSION,
    events: EVENT_SOURCES.map((source) => ({
      ...source,
      contractVersion: PLUGIN_UI_CONTRACT_VERSION,
      supported: source.supported ?? false,
    })),
    kind: PLUGIN_UI_KIND,
    kindVersion: PLUGIN_UI_KIND_VERSION,
    slots: SLOT_SOURCES.map((source) => ({
      ...source,
      contractVersion: PLUGIN_UI_CONTRACT_VERSION,
      renderers: [...source.renderers],
      scopes: [...source.scopes],
      supported: source.supported ?? false,
    })),
  };
}

export const PLUGIN_UI_CATALOG: PluginUiCatalog = buildPluginUiCatalog();

export const PLUGIN_UI_SLOT_IDS: readonly string[] = PLUGIN_UI_CATALOG.slots.map((slot) => slot.id);
export const PLUGIN_UI_CAPABILITY_IDS: readonly string[] = PLUGIN_UI_CATALOG.capabilities.map(
  (capability) => capability.id,
);
export const PLUGIN_UI_EVENT_IDS: readonly string[] = PLUGIN_UI_CATALOG.events.map(
  (event) => event.id,
);

export function getPluginUiSlot(id: string): PluginUiSlotDescriptor | undefined {
  return PLUGIN_UI_CATALOG.slots.find((slot) => slot.id === id);
}

export function getPluginUiCapability(id: string): PluginUiCapabilityDescriptor | undefined {
  return PLUGIN_UI_CATALOG.capabilities.find((capability) => capability.id === id);
}

export function getPluginUiEvent(id: string): PluginUiEventDescriptor | undefined {
  return PLUGIN_UI_CATALOG.events.find((event) => event.id === id);
}
