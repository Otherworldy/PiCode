/**
 * 原生插件 UI 目录：公开位置（slot）、能力与事件 ID 的唯一来源。
 *
 * 契约与可用性是两个维度：
 * - `contractVersion`：该 ID 的语义版本，随 SDK 追加式演进；已发布 ID 的不兼容语义换新 ID。
 * - `supported`：宿主当前是否真的实现并挂载。按真实装配点逐个置 `true`。
 */

import { PLUGIN_GIT_READ_CAPABILITY } from "../workspace/git-read.js";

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

export type PluginUiAccess = "read" | "write";

export interface PluginUiSlotDescriptor {
  id: string;
  contractVersion: number;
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

/**
 * 项目目录的显式分页读授权（3.1 的有界／版本安全分页）。
 *
 * 与 `projects.read` 是两条独立授权：整份快照读的形状不变，分页选择器只在这一条能力下有效。
 * 目录先发布 ID；真实 Electron／配对 Web 验收完成前 `supported` 保持 false，CLI 也因此不注入
 * 分页读口——未宣告可用的能力不能靠已批准的授权绕过。
 */
export const PLUGIN_UI_SESSION_MENU_OPEN_DETAILS = "session.menu.openDetails";

export const PLUGIN_UI_PROJECTS_LIST_CAPABILITY = "projects.list";

/**
 * 插件私有存储（4.1）：只读写该插件自己、该工作区命名空间里的数据。
 *
 * 两条授权互不隐含；作用域是工作区，因此只有工作区作用域 runner 能取得绑定。
 * 装配点：工作区区块 runner 的 `hostRead`/`hostWrite` 帧（见
 * `docs/specs/picode-native-plugin-runner-private-storage.md`）。真实 Electron／配对 Web
 * 验收完成前目录保持不可用。
 */
export const PLUGIN_UI_PLUGIN_SETTINGS_READ_CAPABILITY = "plugin.settings.read";
export const PLUGIN_UI_PLUGIN_SETTINGS_WRITE_CAPABILITY = "plugin.settings.write";

/**
 * 会话面板的执行授权能力 ID。
 *
 * 展示与执行是两个能力：`session.panel.view` 只展示声明的静态面板，不读会话内容；
 * `session.panel.run` 显式授权执行该贡献声明的 runner 入口，即允许宿主以当前 OS 用户运行
 * 已安装、来源受信的 Node 代码。后者不附带任何 Host 数据访问，也不扩大前者的展示范围。
 */
export const PLUGIN_UI_SESSION_PANEL_RUN_CAPABILITY = "session.panel.run";
export const PLUGIN_UI_SETTINGS_SECTION_VIEW_CAPABILITY = "settings.section.view";
export const PLUGIN_UI_SETTINGS_SECTION_RUN_CAPABILITY = "settings.section.run";
export const PLUGIN_UI_APP_MODELS_READ_CAPABILITY = "app.models.read";
export const PLUGIN_UI_WORKSPACE_SECTION_VIEW_CAPABILITY = "workspace.section.view";
export const PLUGIN_UI_WORKSPACE_SECTION_RUN_CAPABILITY = "workspace.section.run";
export const PLUGIN_UI_WORKSPACE_FILES_READ_CAPABILITY = "workspace.files.read";
export const PLUGIN_UI_WORKSPACE_TODOS_READ_CAPABILITY = "workspace.todos.read";
/**
 * 待办完成是独立的一条 write 授权：持有读授权不会让完成动作变得可用。
 * 装配点：`workspace.todos.actions` 区块的 `todosComplete` 直接写动作（不经 runner），
 * 经私有写帧 `nativePlugin/completeWorkspaceTodo` 落到 `ITodoService.complete`。
 */
export const PLUGIN_UI_WORKSPACE_TODOS_COMPLETE_CAPABILITY = "workspace.todos.complete";
export const PLUGIN_UI_WORKSPACE_AUTOMATIONS_READ_CAPABILITY = "workspace.automations.read";
/**
 * 平台文件选择（4.6）：桌面在目标工作区里选，配对手机在本机选后把字节交给 Host 交接。
 * 入口为获准的包内隔离页，选择与交接均受当前附件和工作区约束。
 */
export const PLUGIN_UI_PLATFORM_SELECT_FILE_CAPABILITY = "platform.select-file";
/**
 * 平台受控打开工作区文件（4.6）：把 `select-file` 签发的 `source: "workspace"` 引用交给目标工作区宿主的
 * 系统默认应用。与 `platform.select-file` 是两个独立授权：持有选择不等于允许驱动系统默认应用。
 *
 * 只有桌面确认条与打开能力已单独授权才会打开；配对 Web 明确返回平台不可用。
 */
export const PLUGIN_UI_PLATFORM_OPEN_WORKSPACE_FILE_CAPABILITY = "platform.open-workspace-file";
/**
 * 平台复制文本（4.6）：把插件自带的有界文本写进客户端设备的剪贴板。
 *
 * 与文件选择是两条独立授权：复制不需要工作区，因此是 `app` 作用域的读授权（`app.page` 贡献自己声明即可，
 * 不走 `platform.select-file` 那条例外）。实际执行还要求客户端具备安全上下文剪贴板和受信确认手势。
 */
export const PLUGIN_UI_PLATFORM_COPY_TEXT_CAPABILITY = "platform.copy-text";

/**
 * 会话内容读取能力（3.4）：附件元数据/预览/字节与工具元数据/参数/结果各自独立授权。
 *
 * 每个操作只接受目标恰为该 ID 的绑定：`session.read` 不隐含任何一项，一次授权也不覆盖
 * 其他五项。目录先发布 ID；真实装配验收前 `supported` 保持 false。
 */
export const PLUGIN_UI_SESSION_ATTACHMENT_METADATA_CAPABILITY = "session.attachments.metadata";
export const PLUGIN_UI_SESSION_ATTACHMENT_PREVIEW_CAPABILITY = "session.attachments.preview";
export const PLUGIN_UI_SESSION_ATTACHMENT_BYTES_CAPABILITY = "session.attachments.bytes";
export const PLUGIN_UI_SESSION_TOOL_METADATA_CAPABILITY = "session.tools.metadata";
export const PLUGIN_UI_SESSION_TOOL_INPUT_CAPABILITY = "session.tools.input";
export const PLUGIN_UI_SESSION_TOOL_RESULT_CAPABILITY = "session.tools.result";

/**
 * 会话用户选区读取（3.3）：只发布用户在会话里显式交付的可见用户/助手正文选段。
 *
 * 与 `workspace.selection.read`（资源作用域的文件/Git 选中项）是两条独立授权，互不隐含；
 * 带路径的文件选段不进入本能力的结果。
 */
export const PLUGIN_UI_SESSION_SELECTION_READ_CAPABILITY = "session.selection.read";

export const PLUGIN_UI_SESSION_CONTENT_CAPABILITY_IDS = [
  PLUGIN_UI_SESSION_ATTACHMENT_METADATA_CAPABILITY,
  PLUGIN_UI_SESSION_ATTACHMENT_PREVIEW_CAPABILITY,
  PLUGIN_UI_SESSION_ATTACHMENT_BYTES_CAPABILITY,
  PLUGIN_UI_SESSION_TOOL_METADATA_CAPABILITY,
  PLUGIN_UI_SESSION_TOOL_INPUT_CAPABILITY,
  PLUGIN_UI_SESSION_TOOL_RESULT_CAPABILITY,
] as const;

/** 面板实例身份：全部由 Host 按真实附件、安装副本与 owner 租约签发，插件不能提供或覆盖。 */
export const PLUGIN_UI_RUNNER_PANEL_TARGET_FIELDS = [
  "workspaceKey",
  "sessionId",
  "attachmentId",
  "contributionId",
  "copyId",
  "leaseId",
] as const;

export type PluginUiRunnerPanelTargetField = (typeof PLUGIN_UI_RUNNER_PANEL_TARGET_FIELDS)[number];

/**
 * 首个 runner 面板的显式动作契约（task 1.4 的 SDK/spec 切片）。
 *
 * 契约与可用性分开：该路径已生产装配（`session.panel.run` 在目录里为 `supported: true`），
 * 但订阅、回放与完整公开数据仍属于同一变更的后续任务，本契约不为它们预留字段。
 *
 * 字段集合就是公开面：只发生产派发与渲染真正读取的概念（能否触发、如何去重、目标与载荷、
 * 回执形状），不预告尚未存在的能力。输入编码字节预算由会话面板 Invoke 的归一化独占持有，
 * 这里不复述任何数字，避免 SDK 与协议层各说一套限额。
 */
export interface PluginUiRunnerPanelActionContract {
  /** 只适用于会话面板里声明了 `runner` 的原生组件贡献。 */
  slot: "session.panel";
  renderer: "native";
  /** 贡献必须在清单里声明包内 runner 入口；没有入口的面板不能使用该动作。 */
  runner: "declared";
  /** 显式写动作：执行 runner 可能产生副作用。 */
  access: "write";
  /** 只由真实用户手势触发；页面不能转交或批量执行。 */
  gesture: true;
  /** 唯一写授权来源；只读附加能力（`session.read` 与会话内容读）不扩大执行权，也不能替代它。 */
  requires: readonly [typeof PLUGIN_UI_SESSION_PANEL_RUN_CAPABILITY];
  /** 不可重试：结果不明时不重发，也不以新 ID 自动重发；本切片没有可查询终态的操作。 */
  retry: "never";
  /** 相同 `commandId` 永不重跑：owner 幂等边界只保存并返回首次终态。 */
  dedupe: "commandId";
  /** 传输层不自动重放写操作；断线后只能等既有调用自己的回执。 */
  replay: "never";
  /** 目标钉在 Host 签发的面板实例上；插件请求里没有也不接受身份字段。 */
  target: readonly PluginUiRunnerPanelTargetField[];
  input: {
    /** 只接受该表单声明字段归一后的取值（字符串、有限数字或布尔）。 */
    kind: "form-values";
    normalize: true;
  };
  receipt: {
    kind: "structured";
    /** 对应输出 schema 发布前不返回子进程输出。 */
    includesChildOutput: false;
    /** 不返回子进程私有诊断。 */
    includesDiagnostics: false;
  };
}

/** 目录发布的唯一一份动作契约；渲染、派发与文档都读这里，不各自重写字段。 */
export const PLUGIN_UI_RUNNER_PANEL_ACTION_CONTRACT: PluginUiRunnerPanelActionContract = {
  access: "write",
  dedupe: "commandId",
  gesture: true,
  input: { kind: "form-values", normalize: true },
  receipt: { includesChildOutput: false, includesDiagnostics: false, kind: "structured" },
  renderer: "native",
  replay: "never",
  runner: "declared",
  requires: [PLUGIN_UI_SESSION_PANEL_RUN_CAPABILITY],
  retry: "never",
  slot: "session.panel",
  target: [...PLUGIN_UI_RUNNER_PANEL_TARGET_FIELDS],
};

/**
 * 扩展点的可用性只按真实装配点声明：`supported` 缺省为不可用。
 * 胶囊入口和正文由同一会话状态面板装配，两项一起公开。展开后自动显示的
 * `session.capsule.section` 是同一面板的第三个装配点，目前仅在隔离验收构建启用。
 */
type SlotSource = Pick<PluginUiSlotDescriptor, "id" | "renderers" | "scopes"> & {
  supported?: true;
};

/** design.md 首批扩展点；ID 面向产品语义，独立于 React 组件名。 */
const SLOT_SOURCES: readonly SlotSource[] = [
  { id: "app.navigation", renderers: ["native"], scopes: ["app"] },
  { id: "workspace.navigation", renderers: ["native"], scopes: ["workspace"] },
  { id: "app.page", renderers: ["native", "page"], scopes: ["app"] },
  { id: "session.capsule.entry", renderers: ["native"], scopes: ["session"], supported: true },
  { id: "session.capsule.body", renderers: ["native"], scopes: ["session"], supported: true },
  // 展开后自动显示的独立区块。公开目录当前关闭该扩展点，客户端因此跳过列举和挂载。
  { id: "session.capsule.section", renderers: ["native"], scopes: ["session"] },
  { id: "session.panel", renderers: ["native", "page"], scopes: ["session"] },
  { id: "project.row", renderers: ["native"], scopes: ["workspace"] },
  { id: "project.menu", renderers: ["native"], scopes: ["workspace"], supported: true },
  { id: "session.row", renderers: ["native"], scopes: ["workspace", "session"] },
  { id: "session.menu", renderers: ["native"], scopes: ["workspace", "session"] },
  { id: "session.header", renderers: ["native"], scopes: ["session"], supported: true },
  { id: "session.composer.toolbar", renderers: ["native"], scopes: ["session"], supported: true },
  // 消息操作栏只接受静态贡献，不将所选消息交给 runner。
  { id: "session.message.actions", renderers: ["native"], scopes: ["session"], supported: true },
  { id: "session.tool.detail", renderers: ["native", "page"], scopes: ["session", "resource"] },
  { id: "workspace.files.actions", renderers: ["native"], scopes: ["workspace", "resource"] },
  { id: "workspace.git.actions", renderers: ["native"], scopes: ["workspace"] },
  { id: "workspace.todos.actions", renderers: ["native"], scopes: ["workspace"] },
  { id: "workspace.automations.actions", renderers: ["native"], scopes: ["workspace"] },
  { id: "settings.section", renderers: ["native"], scopes: ["app"], supported: true },
  { id: "settings.page", renderers: ["native", "page"], scopes: ["workspace", "app"] },
  { id: "plugins.detail", renderers: ["native"], scopes: ["workspace"], supported: true },
];

type CapabilitySource = Pick<PluginUiCapabilityDescriptor, "access" | "id" | "scope"> & {
  supported?: true;
};

/** 首批能力 ID。字段语义随 task 1.2 起的授权界面逐步发布；这里不定义领域 DTO。 */
const CAPABILITY_SOURCES: readonly CapabilitySource[] = [
  { access: "read", id: "app.client.read", scope: "app" },
  { access: "read", id: PLUGIN_UI_APP_MODELS_READ_CAPABILITY, scope: "app", supported: true },
  { access: "read", id: "app.settings.read", scope: "app", supported: true },
  { access: "write", id: "app.settings.write", scope: "app", supported: true },
  { access: "read", id: PLUGIN_UI_SETTINGS_SECTION_VIEW_CAPABILITY, scope: "app", supported: true },
  { access: "write", id: PLUGIN_UI_SETTINGS_SECTION_RUN_CAPABILITY, scope: "app", supported: true },
  { access: "read", id: "projects.read", scope: "workspace", supported: true },
  { access: "read", id: PLUGIN_UI_PROJECTS_LIST_CAPABILITY, scope: "workspace", supported: true },
  { access: "read", id: PLUGIN_UI_WORKSPACE_FILES_READ_CAPABILITY, scope: "workspace", supported: true },
  { access: "read", id: PLUGIN_UI_WORKSPACE_TODOS_READ_CAPABILITY, scope: "workspace", supported: true },
  { access: "write", id: PLUGIN_UI_WORKSPACE_TODOS_COMPLETE_CAPABILITY, scope: "workspace", supported: true },
  { access: "read", id: PLUGIN_UI_WORKSPACE_AUTOMATIONS_READ_CAPABILITY, scope: "workspace", supported: true },
  { access: "read", id: PLUGIN_UI_WORKSPACE_SECTION_VIEW_CAPABILITY, scope: "workspace", supported: true },
  { access: "write", id: PLUGIN_UI_WORKSPACE_SECTION_RUN_CAPABILITY, scope: "workspace", supported: true },
  { access: "read", id: PLUGIN_GIT_READ_CAPABILITY, scope: "workspace", supported: true },
  // 4.6 平台选择：桌面与配对 Web 的隔离页复验通过，和文件读取独立授权。
  { access: "read", id: PLUGIN_UI_PLATFORM_SELECT_FILE_CAPABILITY, scope: "workspace", supported: true },
  // 4.6 受控打开：与选择独立授权；桌面可打开，配对 Web 返回平台不可用。
  { access: "read", id: PLUGIN_UI_PLATFORM_OPEN_WORKSPACE_FILE_CAPABILITY, scope: "workspace", supported: true },
  // 4.6 平台复制：客户端设备动作，不需要工作区；与文件选择互不隐含。
  { access: "read", id: PLUGIN_UI_PLATFORM_COPY_TEXT_CAPABILITY, scope: "app", supported: true },
  { access: "read", id: PLUGIN_UI_PLUGIN_SETTINGS_READ_CAPABILITY, scope: "workspace" },
  { access: "write", id: PLUGIN_UI_PLUGIN_SETTINGS_WRITE_CAPABILITY, scope: "workspace" },
  { access: "read", id: "workspace.selection.read", scope: "resource" },
  { access: "read", id: "session.list", scope: "workspace", supported: true },
  { access: "write", id: "session.create", scope: "workspace" },
  { access: "write", id: "session.rename", scope: "session", supported: true },
  { access: "write", id: "session.pin", scope: "session", supported: true },
  { access: "write", id: "session.unread", scope: "session", supported: true },
  { access: "write", id: "session.archive", scope: "session", supported: true },
  // 只允许在已归档会话上通过具名确认表单发起删除。
  { access: "write", id: "session.deleteArchived", scope: "session", supported: true },
  { access: "read", id: "session.read", scope: "session", supported: true },
  // 3.4 会话内容：六个读授权各自独立，与 `session.read` 互不隐含。
  { access: "read", id: PLUGIN_UI_SESSION_ATTACHMENT_METADATA_CAPABILITY, scope: "session", supported: true },
  { access: "read", id: PLUGIN_UI_SESSION_ATTACHMENT_PREVIEW_CAPABILITY, scope: "session", supported: true },
  { access: "read", id: PLUGIN_UI_SESSION_ATTACHMENT_BYTES_CAPABILITY, scope: "session", supported: true },
  { access: "read", id: PLUGIN_UI_SESSION_TOOL_METADATA_CAPABILITY, scope: "session", supported: true },
  { access: "read", id: PLUGIN_UI_SESSION_TOOL_INPUT_CAPABILITY, scope: "session", supported: true },
  { access: "read", id: PLUGIN_UI_SESSION_TOOL_RESULT_CAPABILITY, scope: "session", supported: true },
  // 3.3 用户选区：只读用户显式交付给当前任务的可见消息选段（`session.selection.read`）。
  // 装配点见 `native-plugin-session-selection.ts`；真实手势接纳与桌面/配对 Web 验收完成前
  // `supported` 保持 false，宿主不会因为 ID 存在就宣告可用。
  { access: "read", id: PLUGIN_UI_SESSION_SELECTION_READ_CAPABILITY, scope: "session" },
  // 只授权展示声明的静态会话面板，不授予会话内容或动作调用；装配点见 `native-plugin-panel.ts`。
  { access: "read", id: PLUGIN_UI_SESSION_MENU_OPEN_DETAILS, scope: "workspace" },
  { access: "read", id: "session.panel.view", scope: "session", supported: true },
  // 执行声明的 runner 入口需要单独的写授权；派发见 `native-plugin-panel-runner.ts`，
  // 会话输入路由（`submits: "session-input"`）也由它授权。
  { access: "write", id: PLUGIN_UI_SESSION_PANEL_RUN_CAPABILITY, scope: "session", supported: true },
  { access: "write", id: "session.input", scope: "session" },
];

/**
 * 会话历史已提交变化（3.3 的增量切面）：只回答「这个会话的历史变过」。
 *
 * 帧里只有一格序号（`{ revision }`），插件收到后自行用既有 `session.read` 重新查询；
 * 没有条目、正文、游标、分支或会话 ID。装配点：会话作用域 runner 的
 * `hostSessionHistoryEvent` 租约（见 `docs/specs/picode-native-plugin-history-updates.md`）。
 * 真实 Electron／配对 Web 验收完成前公开目录保持不可用。
 */
export const PLUGIN_UI_SESSION_HISTORY_CHANGED_EVENT = "session.history.changed";

const EVENT_SOURCES: readonly (Pick<PluginUiEventDescriptor, "id" | "scope"> & {
  supported?: true;
})[] = [
  { id: "app.settings.changed", scope: "app", supported: true },
  { id: "session.status.changed", scope: "session" },
  { id: PLUGIN_UI_SESSION_HISTORY_CHANGED_EVENT, scope: "session" },
  // 工作区变更通知（4.3）：只回答「这个工作区变过」，不承诺路径或内容。
  // 装配点：文件／Git 区块的 `nativePlugin/workspaceChanges` 订阅（见 `native-plugin-workspace-changes`）。
  { id: "workspace.changed", scope: "workspace", supported: true },
  { id: "workspace.files.changed", scope: "workspace" },
  // 两个事件分别来自当前窗口 Host 的领域提交源，载荷只含修订号。
  { id: "workspace.todos.changed", scope: "workspace", supported: true },
  { id: "workspace.automations.changed", scope: "workspace", supported: true },
  // 项目目录提交（3.1）：装配点 = 窗口目录所有者 `onChanged` → 观察层 → `project.row` 租约。
  { id: "projects.changed", scope: "workspace", supported: true },
  { id: "plugin.settings.changed", scope: "workspace" },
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
