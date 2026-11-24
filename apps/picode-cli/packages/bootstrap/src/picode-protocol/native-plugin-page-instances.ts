import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import {
  getPluginUiCapability,
  getPluginUiSlot,
  isPluginUiContribution,
  parsePluginGitReadRequest,
  PLUGIN_GIT_READ_CAPABILITY,
  PLUGIN_UI_WORKSPACE_AUTOMATIONS_READ_CAPABILITY,
  PLUGIN_UI_PLUGIN_SETTINGS_READ_CAPABILITY,
  PLUGIN_UI_PLUGIN_SETTINGS_WRITE_CAPABILITY,
  PLUGIN_UI_WORKSPACE_FILES_READ_CAPABILITY,
  PLUGIN_UI_APP_MODELS_READ_CAPABILITY,
  PLUGIN_UI_CONTRACT_VERSION,
  PLUGIN_UI_KIND_VERSION,
  PLUGIN_UI_PROJECTS_LIST_CAPABILITY,
  PLUGIN_UI_PLATFORM_COPY_TEXT_CAPABILITY,
  PLUGIN_UI_PLATFORM_OPEN_WORKSPACE_FILE_CAPABILITY,
  PLUGIN_UI_PLATFORM_SELECT_FILE_CAPABILITY,
  PLUGIN_UI_SETTINGS_SECTION_VIEW_CAPABILITY,
  PLUGIN_UI_SETTINGS_SECTION_RUN_CAPABILITY,
  PLUGIN_UI_WORKSPACE_SECTION_RUN_CAPABILITY,
  PLUGIN_UI_WORKSPACE_SECTION_VIEW_CAPABILITY,
  PLUGIN_UI_WORKSPACE_TODOS_COMPLETE_CAPABILITY,
  PLUGIN_UI_WORKSPACE_TODOS_READ_CAPABILITY,
  resolvePluginUiContribution,
  type PluginContribution,
  type PluginUiActionDeclaration,
  type PluginUiNode,
} from "@picode/contracts";
import {
  workspaceKey,
  type NativePluginBinding,
  type NativePluginClientAttachment,
  type NativePluginGrantTarget,
  type NativePluginUiRunnerWorkspaceReadCapability,
} from "@picode/pi-host";
import { createPluginHostPreferencesDelivery, NATIVE_PLUGIN_PROJECTS_LIMITS, zcodeNativePluginProjectsPageRequestSchema, zcodeNativePluginProjectsSnapshotParamsSchema, type PluginHostPreferencesEvent, type ZCodeNativePluginProjectsPageRequest, type ZCodeNativePluginWorkspaceChangeEvent, type ZCodeNativePluginWorkspaceSectionSlot } from "@picode/shared";
import {
  NATIVE_PLUGIN_PAGE_MAX_NAVIGATION_ENTRIES,
  type ZCodeNativePluginPageNavigationEntry,
  type ZCodeNativePluginPageParams,
} from "@picode/shared";
import { configureZCodePlugin } from "../plugins.js";
import { attachmentIdFor, isUnsupportedNativePluginScope } from "./native-plugin-attachment.js";
import {
  NativePluginPageAssetResolver,
  type NativePluginPageAsset,
} from "./native-plugin-page-assets.js";
import type {
  NativePluginRuntimeAuthority,
  NativePluginRuntimeCloseEvent,
} from "./native-plugin-runtime-authority.js";
import { resolveSurfaceEntry } from "./native-plugin-runtime-contract.js";
import { createNativePluginRuntimeUiRunner } from "./native-plugin-runtime-runner.js";
import { createNativePluginSettingsRunner } from "./native-plugin-settings-runner.js";
import { createSectionWorkspaceFilesReader, type NativePluginWorkspaceFilesRead } from "./native-plugin-workspace-files.js";
import { createNativePluginWorkspaceChanges, type WorkspaceChangesPort } from "./native-plugin-workspace-changes.js";
import type { NativePluginHostPreferencesReader, NativePluginHostPreferencesWriter } from "./native-plugin-host-preferences.js";
import { parseSectionPatch, parseSectionSessionCreateInput, parseSectionSessionMetadataInput, parseSectionTodoId, sectionActionTarget, SECTION_DETAIL_RUNNER_TARGET, SECTION_SESSION_CREATE_TARGET, SECTION_SESSION_METADATA_TARGET, SECTION_TODOS_COMPLETE_TARGET, SESSION_CREATE_CAPABILITY, sessionWriteCapability, SETTINGS_WRITE, workspaceSectionReadCapabilities, type SectionSessionCreate, type SectionSessionMetadataWrite, type WorkspaceSectionReadCapability } from "./native-plugin-settings-actions.js";

/**
 * 原生插件独立页面（`app.page`）的 Host 侧实例生命周期（task 2.3 CLI 切片）。
 *
 * 这一层只回答「已认证客户端能不能列出/打开/关闭一个包内页面实例，以及这个实例的不透明
 * 令牌能换到哪些字节」。它不解析 URL、不监听端口、不留存页面消息：传输层（桌面专用 scheme、
 * 配对手机独立端口）负责认证连接与 URL 映射，然后调用这里的方法。
 *
 * ```text
 * list   认证附件 → 等当前装配 → 逐个复核展示授权 → 可打开的 app.page 目录
 * open   认证附件 → 冻结绑定（附件 + 工作区 + 安装代次 + app 作用域租约）
 *        → 不透明实例 ID + 每实例通道令牌，不启动页面、不启动 runner/MCP
 * read   实例令牌 → 已冻结绑定 → NativePluginPageAssetResolver（路径归一 + 代次复核 + 有界字节）
 * close  认证附件 → 摘除实例并归还绑定
 * 附件 detach / Host dispose → 按附件回收实例，旧令牌的迟到请求一律拒绝
 * ```
 *
 * 身份一律由 Host 派生：请求里的附件 id 只是「连接」选择器，真正的工作区 key 从认证后的
 * 附件推导；插件 id、贡献 id 只能指向当前装配代次里已声明的 `app.page` 页面贡献。
 * 页面实例绑定 `app` 作用域，因此不随会话开合失效，只随附件换代、撤权、重装与 Host 退出失效。
 */

/** 有界实例与目录：额度满时拒绝新的打开，不淘汰别人正在使用的实例。 */
export const NATIVE_PLUGIN_PAGE_INSTANCE_LIMITS = Object.freeze({
  maxInstances: 8,
  maxListedPages: 32,
} as const);

export type NativePluginPageInstanceLimits = {
  [Key in keyof typeof NATIVE_PLUGIN_PAGE_INSTANCE_LIMITS]: number;
};

export const NATIVE_PLUGIN_PAGE_INSTANCE_ERROR_CODES = [
  "plugin_page_instance_denied",
  "plugin_page_instance_detached",
  "plugin_page_instance_invalid",
  "plugin_page_instance_limit",
  "plugin_page_instance_not_granted",
  "plugin_page_instance_stale",
  "plugin_page_instance_unavailable",
  "plugin_page_instance_unsupported",
] as const;

export type NativePluginPageInstanceErrorCode =
  (typeof NATIVE_PLUGIN_PAGE_INSTANCE_ERROR_CODES)[number];

/** 失败回执：只有稳定码与固定文案，不携带插件路径、安装目录、令牌或内部错误。 */
export interface NativePluginPageInstanceFailure {
  status: "error";
  code: NativePluginPageInstanceErrorCode;
  message: string;
}

const ERROR_MESSAGES: Readonly<Record<NativePluginPageInstanceErrorCode, string>> = {
  plugin_page_instance_denied: "Plugin page resource is not available",
  plugin_page_instance_detached: "Plugin page instance is not attached to this connection",
  plugin_page_instance_invalid: "Plugin page instance request is invalid",
  plugin_page_instance_limit: "Plugin page instance limit is reached",
  plugin_page_instance_not_granted: "Plugin page display permission has not been granted",
  plugin_page_instance_stale: "Plugin page install generation changed",
  plugin_page_instance_unavailable: "Plugin page is not available",
  plugin_page_instance_unsupported: "Plugin page is not supported",
};

const APP_PAGE_SLOT = "app.page";
const SETTINGS_PAGE_SLOT = "settings.page";
type SettingsPageOperation<K> = Extract<ZCodeNativePluginPageParams, { kind: K }>;
/**
 * 页面实例的展示授权。公开目录当前只有一个 app 作用域、读访问的能力 ID
 * （`app.client.read`），因此本期用它作为「可以加载这个贡献的包内页面」的唯一凭据：
 * 贡献必须自己声明它，用户必须显式授予它。这里不发明任何写能力，也不新增目录 ID。
 */
const APP_PAGE_DISPLAY_CAPABILITY_ID = "app.client.read";
const APP_PAGE_DISPLAY_TARGET: NativePluginGrantTarget = {
  family: "capability",
  id: APP_PAGE_DISPLAY_CAPABILITY_ID,
  version: PLUGIN_UI_CONTRACT_VERSION,
};
const SETTINGS_SECTION_SLOT = "settings.section";
const SETTINGS_SECTION_DISPLAY_TARGET: NativePluginGrantTarget = {
  family: "capability",
  id: PLUGIN_UI_SETTINGS_SECTION_VIEW_CAPABILITY,
  version: PLUGIN_UI_CONTRACT_VERSION,
};
/**
 * 设置事件线的读取授权与变更事件。与展示授权分开签发：页面能显示，不代表能读宿主设置。
 * 贡献必须同时声明这两项，并由用户显式授予读取能力；两个 ID 都来自公开目录。
 */
const APP_PAGE_SETTINGS_READ_CAPABILITY_ID = "app.settings.read";
const APP_PAGE_SETTINGS_CHANGED_EVENT_ID = "app.settings.changed";
const APP_SETTINGS_READ_TARGET: NativePluginGrantTarget = {
  family: "capability",
  id: APP_PAGE_SETTINGS_READ_CAPABILITY_ID,
  version: PLUGIN_UI_CONTRACT_VERSION,
};

/** 每实例通道令牌：32 字节 CSPRNG → 43 字符 base64url，传输层把它写进 URL 路径段。 */
const INSTANCE_TOKEN_BYTES = 32;
const INSTANCE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const MAX_ATTACHMENT_ID_CHARS = 512;
const MAX_INSTANCE_ID_CHARS = 128;
const MAX_PLUGIN_ID_CHARS = 256;
const MAX_CONTRIBUTION_ID_CHARS = 64;
const MAX_WORKSPACE_CHARS = 4096;
const MAX_RELATIVE_PATH_CHARS = 512;
const MAX_SESSION_ID_CHARS = 200;
/** 选中项目成员：上限与目录投影的成员 id 同一口径，CLI 不解析也不核对存在性。 */
const MAX_MEMBER_ID_CHARS = NATIVE_PLUGIN_PROJECTS_LIMITS.maxMemberIdChars;
/**
 * 每个区块实例最多记录的接纳次数。额度满后不淘汰旧记录也不重置，
 * 只在回执与快照上给 `renewRequired`，由客户端显式重开一个实例。
 */
const MAX_SECTION_COMMANDS = 64;

const CLIENT_KEYS = ["connectionAttachmentId", "connectionGeneration", "workspace"] as const;
const OPEN_KEYS = [...CLIENT_KEYS, "contributionId", "pluginId"] as const;
const CLOSE_KEYS = [...CLIENT_KEYS, "instanceId"] as const;
const READ_KEYS = ["instanceId", "maxBytes", "relativePath", "signal", "token"] as const;
const WORKSPACE_KEYS = ["remoteSessionId", "workspaceIdentity", "workspacePath"] as const;

/** Host 认证过的客户端工作区；`workspaceIdentity` 与 `workspacePath` 的语义沿用全仓约定。 */
export interface NativePluginPageWorkspace {
  workspacePath: string;
  workspaceIdentity?: string;
  /** 远端 workspace 不在本机原生插件范围内：请求直接按不可用拒绝。 */
  remoteSessionId?: string;
}

/**
 * 已认证客户端的入口：连接附件 id 与代次由 Host 从真实连接给出，
 * 工作区由 Host 认证；这里不接受插件自报的工作区、插件 id 或安装目录。
 */
export interface NativePluginPageClientInput {
  connectionAttachmentId: string;
  connectionGeneration: number;
  workspace: NativePluginPageWorkspace;
}

export interface NativePluginPageOpenInput extends NativePluginPageClientInput {
  pluginId: string;
  contributionId: string;
  hostPreferencesWrite?: true | undefined;
  slot?: ZCodeNativePluginWorkspaceSectionSlot | undefined;
  /**
   * 已安装插件详情目标：只有 `plugins.detail` 可以带，打开时必须与 `pluginId` 相等。
   * 它是选择器而不是授权：附件、工作区、安装代次与区块授权仍按既有链路复核。
   */
  installedPluginId?: string | undefined;
  /** 选中会话选择器：只有 `session.row` 可以带，打开时按活动 owner 租约冻结进实例。 */
  sessionId?: string | undefined;
  /**
   * 选中项目目录成员选择器：只有 `project.menu` 可以带，打开时冻结进实例并计入复用键。
   * 它是选择器而不是授权：CLI 没有目录，存在性与地址仍由窗口 Host 的目录所有者裁决。
   */
  memberId?: string | undefined;
}

type SectionSessionWrite =
  | (SectionSessionCreate & { sessionId?: never })
  | (SectionSessionMetadataWrite & { sessionId: string });

/** 私有写请求：会话行的目标取自实例，工作区创建不带目标。绑定身份只用于 Host 去重。 */
export type NativePluginSessionMetadataWriteRequest = SectionSessionWrite & {
  binding: { bindingId: string; generation: number };
  commandId: string;
};

/** 私有写帧的有界回执：只在这一次动作确实派发过领域写时出现。 */
export interface NativePluginPageSectionReceipt {
  /**
   * `stale` 表示领域跑过但没有清除（已读 CAS 未命中，或删除已归档的目标已退出归档）；
   * `unknown` 表示已派发但终态不明。两者都请列表所有者重读一次，不自动重试。
   */
  status: "ok" | "stale" | "unknown";
}

/** 区块动作的终态；`renewRequired` 只在额度用尽的那一条上出现。 */
export interface NativePluginPageSectionResult {
  status: "sectionAction";
  outcome: "ok" | "rejected" | "error";
  renewRequired?: true;
  receipt?: NativePluginPageSectionReceipt;
}

export interface NativePluginPageCloseInput extends NativePluginPageClientInput {
  instanceId: string;
}

/**
 * 复制文本的活体复核口（task 4.6）：与关闭同一份已认证客户端身份，只多一个实例 id。
 * 调用方不能自报插件、贡献、目录项或令牌：声明、目录可用与逐目标授予全由既有登记回答。
 */
export type NativePluginPageCopyTextRecheckInput = NativePluginPageCloseInput;

/** 复核回执只有布尔结论：未授权与任何失败对客户端是同一件事，不泄露到底是哪一道门没过。 */
export interface NativePluginPageCopyTextRecheckOutcome {
  status: "copyTextRecheck";
  authorized: boolean;
}

/**
 * 选择票据的实例读取口（task 4.6）：拿本连接的已认证凭据与实例句柄，回答当前实例身份。
 * `surface` 由渲染面带出，只是登记来源标签；读不到就返回 undefined，不确认别人的实例是否存在。
 */
export interface NativePluginPageSelectionInstanceInput extends NativePluginPageClientInput {
  pluginId: string;
  instanceId: string;
  surface: "page" | "section" | "panel";
  requireOpenDeclaration?: boolean | undefined;
}

/** 读到的实例身份：绑定与 `NativePluginBinding` 同源，调用方随后仍要交 `verify` 复核。 */
export interface NativePluginPageSelectionInstance {
  pluginId: string;
  instanceId: string;
  surface: "page" | "section";
  bindingId: string;
  bindingGeneration: number;
}

/** 令牌资源入口：传输层只做 URL → 实例的映射，路径仍由解析器归一与收敛。 */
export interface NativePluginPageReadInput {
  instanceId: string;
  token: string;
  relativePath: string;
  signal?: AbortSignal;
  /** 调用方只能收紧单次响应预算。 */
  maxBytes?: number;
}

/** 设置事件帧的目标：与页面实例同一连接附件、工作区、连接代次与实例 id。 */
export interface NativePluginPageSettingsInput extends NativePluginPageClientInput {
  instanceId: string;
}

/** Host 私有同步命令：订阅、投递已提交快照、确认在途序号、释放租约。 */
export type NativePluginPageSettingsCommand =
  | (NativePluginPageSettingsInput & { action: "subscribe" })
  | (NativePluginPageSettingsInput & { action: "offer"; event: PluginHostPreferencesEvent })
  | (NativePluginPageSettingsInput & { action: "ack"; sequence: number })
  | (NativePluginPageSettingsInput & { action: "release" });

/**
 * 设置命令回执。`delivery` 携带本次放行的帧捕获（租约内序号 + 公开快照），Host 直接把它
 * 写进当前端口；`idle` 表示已排队或无需发送；`unavailable` 表示该实例没有可用的设置租约。
 */
export type NativePluginPageSettingsOutcome =
  | { payload: PluginHostPreferencesEvent; sequence: number; status: "delivery" }
  | { status: "subscribed" }
  | { status: "idle" }
  | { status: "unavailable" };

/** 一个可打开的独立页面：只发布导航所需的声明字段，不返回入口或安装信息。 */
export interface NativePluginPageListing {
  contributionId: string;
  pluginId: string;
  title: string;
}

/**
 * 打开成功的句柄：实例 ID 与令牌都由 Host 签发，`entry` 是清单声明的页面入口。
 * `generation` 是签发绑定时的 Host 代次，任何重新签发都会前进；传输层用它拼 URL。
 */
export interface NativePluginPageHandle {
  contributionId: string;
  entry: string;
  generation: number;
  instanceId: string;
  pluginId: string;
  /**
   * 本实例可用的受控平台意图（task 4.6）。只在「这条贡献自己声明 + 目录可用 + 逐目标已授予」时
   * 出现；省略字段表示不宣告任何意图。
   */
  scopedPlatformIntents?: readonly ("copy-text" | "select-file" | "open-workspace-file")[];
  token: string;
}

export type NativePluginPageListOutcome =
  | { status: "listed"; pages: NativePluginPageListing[] }
  | NativePluginPageInstanceFailure;

export type NativePluginPageOpenOutcome =
  | { status: "opened"; instance: NativePluginPageHandle }
  | NativePluginPageInstanceFailure;

export type NativePluginPageCloseOutcome =
  | { status: "closed" }
  | NativePluginPageInstanceFailure;

export type NativePluginPageAssetOutcome =
  | { status: "ok"; asset: NativePluginPageAsset }
  | NativePluginPageInstanceFailure;

export interface NativePluginPageInstancesOptions {
  runtime: NativePluginRuntimeAuthority;
  readHostPreferences?: NativePluginHostPreferencesReader;
  writeHostPreferences?: NativePluginHostPreferencesWriter;
  readWorkspaceGit?(workspace: NativePluginPageWorkspace, input: unknown, signal: AbortSignal): Promise<unknown>;
  readWorkspaceFiles?(workspace: NativePluginPageWorkspace, input: unknown, signal: AbortSignal): ReturnType<NativePluginWorkspaceFilesRead>;
  workspaceTaskReaders?: Partial<Record<Exclude<WorkspaceSectionReadCapability, "projects.read" | "session.list" | typeof PLUGIN_UI_PROJECTS_LIST_CAPABILITY>, (
    workspace: NativePluginPageWorkspace, input: unknown, signal: AbortSignal,
  ) => Promise<unknown>>>;
  /**
   * 待办完成的直接写端口（私有写帧 `nativePlugin/completeWorkspaceTodo`）：CLI 只发一次严格帧，
   * 授权复核、作用域复核与领域写入全在 Host 侧完成。一次调用最多一次写入，不重试。
   */
  writeWorkspaceTodo?(workspace: NativePluginPageWorkspace, todoId: string, signal: AbortSignal): Promise<unknown>;
  /**
   * 会话行单会话写的直接写端口（私有写帧 `nativePlugin/writeSessionMetadata`）：CLI 只发一次严格帧，
   * 托管复核、动作→能力派生与领域写入全在 Host 侧完成。一次调用最多一次写入，不重试。
   */
  writeSessionMetadata?(workspace: NativePluginPageWorkspace, request: NativePluginSessionMetadataWriteRequest, signal: AbortSignal): Promise<unknown>;
  readProjects?(signal: AbortSignal): Promise<unknown>;
  /**
   * 项目目录的显式分页读口（`projects.list`）：选择器只含修订号、页偏移与页大小，
   * 整份快照仍走 `readProjects`。缺省时该能力不可用。
   */
  readProjectsPage?(page: ZCodeNativePluginProjectsPageRequest, signal: AbortSignal): Promise<unknown>;
  /**
   * 能力是否已在公开目录宣告可用。缺省读公开目录；只有测试会注入以覆盖 `supported` 翻转前后的
   * 行为，生产路径不能借这个参数放宽任何能力。
   */
  capabilitySupported?(id: string): boolean;
  /** 仅供隔离测试启用设置页；默认使用公开槽位目录。 */
  settingsPageSupported?: boolean;
  readSessionList?(workspace: NativePluginPageWorkspace, input: unknown, signal: AbortSignal): Promise<unknown>;
  workspaceChanges?: WorkspaceChangesPort;
  /** 上限只作为构造参数暴露给测试；生产路径用发布的默认值。 */
  limits?: Partial<NativePluginPageInstanceLimits>;
  /** 单次资源响应预算；高于解析器的硬上限按硬上限处理。 */
  maxBytes?: number;
}

/** 一个已装配代次（安装副本 + 其贡献声明），只读快照。 */
interface AssembledGeneration {
  pluginId: string;
  contributions: readonly PluginContribution[];
  viewId: string;
}

interface PageCandidate {
  contributionId: string;
  entry: string;
  pluginId: string;
  title: string;
  viewId: string;
}

interface SectionCandidate extends Omit<PageCandidate, "entry"> {
  slot: ZCodeNativePluginWorkspaceSectionSlot | typeof SETTINGS_SECTION_SLOT;
  view: PluginUiNode;
  actions: PluginUiActionDeclaration[];
  settingsEvents: boolean;
  /**
   * 本槽位可订阅的领域变更事件（槽位决定事件，声明只决定「要不要订阅」），`undefined` 表示该槽位不接
   * 变更通知。事件与读取授权精确配对：`workspace.todos.changed` 只跟 `workspace.todos.read`，
   * `workspace.automations.changed` 只跟 `workspace.automations.read`，`projects.changed` 只跟
   * `projects.read`。
   */
  workspaceChanges?: SectionWorkspaceChanges;
  hasRunner: boolean;
}

interface SectionWorkspaceChanges {
  event: ZCodeNativePluginWorkspaceChangeEvent;
  readCapability: NativePluginUiRunnerWorkspaceReadCapability;
}

/**
 * 槽位 → 变更事件 + 读取授权。只列真正接线的槽位：申报别的事件的贡献不会因此得到订阅，
 * 同一路径的事件也不会被别的槽位借用。
 */
const SECTION_WORKSPACE_CHANGES: Readonly<Record<string, SectionWorkspaceChanges>> = {
  "workspace.files.actions": { event: "workspace.changed", readCapability: PLUGIN_UI_WORKSPACE_FILES_READ_CAPABILITY },
  "workspace.git.actions": { event: "workspace.changed", readCapability: PLUGIN_GIT_READ_CAPABILITY },
  "workspace.todos.actions": { event: "workspace.todos.changed", readCapability: PLUGIN_UI_WORKSPACE_TODOS_READ_CAPABILITY },
  "workspace.automations.actions": { event: "workspace.automations.changed", readCapability: PLUGIN_UI_WORKSPACE_AUTOMATIONS_READ_CAPABILITY },
  // 项目目录行：目录提交只配目录读取；事件不带内容，插件收到后自己重读 `nativePlugin/readProjects`。
  "project.row": { event: "projects.changed", readCapability: "projects.read" },
};

/** 实例归属：全部来自认证附件与装配快照，调用方不能自带。 */
interface PageOwner {
  attachment: NativePluginClientAttachment;
  attachmentId: string;
  connectionGeneration: number;
  workspaceKey: string;
  workspace: NativePluginPageWorkspace;
}

type PageInstance = PageOwner & {
  binding: NativePluginBinding;
  closed: boolean;
  contributionId: string;
  instanceId: string;
  pluginId: string;
  settings?: PageSettingsLease;
  sectionRunnerBlocked?: true;
  sectionRunner?: {
    runner: ReturnType<typeof createNativePluginSettingsRunner>;
    bindings: NativePluginBinding[];
  };
} & ({ entry: string; token: string; settingsPage?: { saving: boolean } } | {
  section: SectionCandidate;
  /**
   * 本实例已消耗的 `commandId` 与那一次的终态：有界去重是 CLI 的职责，
   * 重复调用拿到同一次结算（含回执）而不再发帧；键数同时是实例的动作额度。
   */
  settledCommands: Map<string, NativePluginPageSectionResult>;
  invoking: boolean;
  hostPreferencesWrite: boolean;
  sectionWrite?: AbortController;
  /**
   * 打开时冻结的选中会话与当时的 owner 租约：只有同一附件工作区 key 上的活动租约才写入，
   * 且租约换代（会话重开）后旧实例不再可写、也不被复用。
   */
  sessionRow?: { leaseId: string; sessionId: string };
  /**
   * 打开时冻结的选中项目成员：只作为实例复用键，不进动作帧、输入或读帧。
   * CLI 不核对成员是否仍在目录里，也不把它当授权凭据。
   */
  projectMenu?: { memberId: string };
});

/**
 * 每实例唯一的设置租约：读取绑定与出站序号都在这里。
 *
 * `closed` 是墓碑：释放、撤权、关闭或附件 detach 之后，同一实例不再签发第二份租约，
 * 旧 ACK 也就没有新槽位可以释放。序号从 1 开始、按租约单调分配，ACK 只认当前在途的那一个。
 */
interface PageSettingsLease {
  binding: NativePluginBinding;
  closed: boolean;
  queue: ReturnType<typeof createPluginHostPreferencesDelivery>;
  response?: NativePluginPageSettingsOutcome;
}

type OwnerResult = { status: "ok"; owner: PageOwner } | NativePluginPageInstanceFailure;

/**
 * 独立页面实例注册表：本 CLI 进程内有界、单所有者。
 *
 * 实例只是「冻结的绑定 + 不透明令牌 + 声明的入口」。页面本身由客户端加载，
 * 因此这里没有子进程或定时器，关闭路径是同步且幂等的。
 */
export class NativePluginPageInstances {
  private disposed = false;
  private disposePromise?: Promise<void>;
  private readonly runnerClosures = new Set<Promise<void>>();
  private readonly instances = new Map<string, PageInstance>();
  private readonly limits: NativePluginPageInstanceLimits;
  private readonly resolver: NativePluginPageAssetResolver;
  private readonly runtime: NativePluginRuntimeAuthority;
  private readonly readHostPreferences: NativePluginHostPreferencesReader | undefined;
  private readonly writeHostPreferences: NativePluginHostPreferencesWriter | undefined;
  private readonly readWorkspaceGit: NativePluginPageInstancesOptions["readWorkspaceGit"];
  private readonly readWorkspaceFiles: NativePluginPageInstancesOptions["readWorkspaceFiles"];
  private readonly workspaceTaskReaders: NativePluginPageInstancesOptions["workspaceTaskReaders"];
  private readonly writeWorkspaceTodo: NativePluginPageInstancesOptions["writeWorkspaceTodo"];
  private readonly writeSessionMetadata: NativePluginPageInstancesOptions["writeSessionMetadata"];
  private readonly readProjects: NativePluginPageInstancesOptions["readProjects"];
  private readonly readProjectsPage: NativePluginPageInstancesOptions["readProjectsPage"];
  private readonly capabilitySupported: (id: string) => boolean;
  private readonly settingsPageSupported: boolean;
  private readonly readSessionList: NativePluginPageInstancesOptions["readSessionList"];
  private readonly workspaceChanges: ReturnType<typeof createNativePluginWorkspaceChanges> | undefined;
  private readonly unsubscribe: () => void;

  constructor(options: NativePluginPageInstancesOptions) {
    this.runtime = options.runtime;
    this.readHostPreferences = options.readHostPreferences;
    this.writeHostPreferences = options.writeHostPreferences;
    this.readWorkspaceGit = options.readWorkspaceGit;
    this.readWorkspaceFiles = options.readWorkspaceFiles;
    this.workspaceTaskReaders = options.workspaceTaskReaders;
    this.writeWorkspaceTodo = options.writeWorkspaceTodo;
    this.writeSessionMetadata = options.writeSessionMetadata;
    this.readProjects = options.readProjects;
    this.readProjectsPage = options.readProjectsPage;
    // 唯一可用性来源：公开目录。测试可注入，生产不能放宽。
    this.capabilitySupported = options.capabilitySupported
      ?? ((id) => getPluginUiCapability(id)?.supported === true);
    this.settingsPageSupported =
      options.settingsPageSupported ?? (getPluginUiSlot(SETTINGS_PAGE_SLOT)?.supported === true);
    this.readSessionList = options.readSessionList;
    this.workspaceChanges = options.workspaceChanges && createNativePluginWorkspaceChanges(options.workspaceChanges);
    this.limits = {
      maxInstances: boundLimit(
        options.limits?.maxInstances,
        NATIVE_PLUGIN_PAGE_INSTANCE_LIMITS.maxInstances,
      ),
      maxListedPages: boundLimit(
        options.limits?.maxListedPages,
        NATIVE_PLUGIN_PAGE_INSTANCE_LIMITS.maxListedPages,
      ),
    };
    this.resolver = new NativePluginPageAssetResolver({
      ...(options.maxBytes === undefined ? {} : { maxBytes: options.maxBytes }),
      runtime: options.runtime,
    });
    this.unsubscribe = options.runtime.onClose((event) => this.handleClose(event));
  }

  /**
   * 可打开的独立页面目录：只有当前装配代次里「已声明页面渲染器、声明并获批展示授权」的
   * `app.page` 贡献进入结果。逐个签名并复核，撤权、旧代次与缺授权的条目不会出现。
   */
  async list(raw: unknown): Promise<NativePluginPageListOutcome> {
    const result = await this.listPages(raw, false);
    return result.status === "error" ? result : { status: "listed", pages: result.pages };
  }

  listWithNavigation(raw: unknown) {
    return this.listPages(raw, true);
  }

  private async listPages(raw: unknown, includeNavigation: boolean) {
    const input = parseClientInput(raw, CLIENT_KEYS);
    if (!input) return failure("plugin_page_instance_invalid");
    const ready = await this.readyOwner(input);
    if (this.disposed) return failure("plugin_page_instance_unavailable");
    if (ready.status === "error") return ready;
    const { owner } = ready;

    const assembled = this.runtime.listAssembledContributions(owner.workspaceKey);
    const pages: NativePluginPageListing[] = [];
    const authorizedPages: PageCandidate[] = [];
    for (const candidate of collectCandidates(assembled)) {
      if (pages.length >= this.limits.maxListedPages) break;
      try {
        withTemporaryBinding(this.runtime, owner, candidate, () => undefined);
      } catch {
        continue;
      }
      if (includeNavigation) authorizedPages.push(candidate);
      pages.push({
        contributionId: candidate.contributionId,
        pluginId: candidate.pluginId,
        title: candidate.title,
      });
    }
    return {
      status: "listedWithNavigation" as const,
      pages,
      navigationEntries: includeNavigation ? collectNavigation(assembled, authorizedPages) : [],
    };
  }

  /**
   * 打开一个独立页面实例。
   *
   * 同一附件、工作区与贡献重复打开收口到同一个实例：重新渲染或重新取用不额外占额度，
   * 也不会在撤销/换代之外的重复打开上换掉客户端已经拿到的令牌。冻结的绑定已经不成立时
   * 先安全摘除，再按当前授权重新签发。
   */
  async open(raw: unknown): Promise<NativePluginPageOpenOutcome> {
    const input = parseOpenInput(raw);
    if (!input) return failure("plugin_page_instance_invalid");
    const outcome = await this.openSurface(input, "page");
    if (outcome.status === "error") return outcome;
    const { instance } = outcome;
    return "entry" in instance
      ? pageHandle(instance, [
          ...this.copyTextIntents(instance),
          ...(this.canUseWorkspaceFileIntent(instance, PLUGIN_UI_PLATFORM_SELECT_FILE_CAPABILITY) ? ["select-file" as const] : []),
          ...(this.canUseWorkspaceFileIntent(instance, PLUGIN_UI_PLATFORM_OPEN_WORKSPACE_FILE_CAPABILITY) ? ["open-workspace-file" as const] : []),
        ])
      : failure("plugin_page_instance_unsupported");
  }

  async listSettingsPages(input: SettingsPageOperation<"listSettingsPages">) {
    if (!this.settingsPageSupported) return failure("plugin_page_instance_unsupported");
    const ready = await this.readyOwner(input, true);
    if (ready.status === "error") return ready;
    const { owner } = ready;
    const generations = this.runtime.listAssembledContributions(owner.workspaceKey)
      .filter(({ pluginId }) => pluginId === input.installedPluginId);
    const pages: Array<NativePluginPageListing & { viewId: string }> = [];
    for (const candidate of collectCandidates(generations, SETTINGS_PAGE_SLOT)) {
      if (pages.length >= this.limits.maxListedPages) break;
      try {
        withTemporaryBinding(this.runtime, owner, candidate, () => undefined);
      } catch {
        continue;
      }
      const { pluginId, contributionId, title, viewId } = candidate;
      pages.push({ pluginId, contributionId, title, viewId });
    }
    return { status: "listedSettingsPages" as const, pages };
  }

  async openSettingsPage(input: SettingsPageOperation<"openSettingsPage">) {
    if (!this.settingsPageSupported) return failure("plugin_page_instance_unsupported");
    const outcome = await this.openSurface({ ...input, pluginId: input.installedPluginId, installedPluginId: undefined }, "page", input.viewId);
    if (outcome.status === "error") return outcome;
    const { instance } = outcome;
    if (!("entry" in instance) || !instance.settingsPage) return failure("plugin_page_instance_unsupported");
    return {
      status: "openedSettingsPage" as const,
      instance: { ...pageHandle(instance, []).instance, viewId: instance.binding.viewId },
    };
  }

  async configureSettingsPage(input: SettingsPageOperation<"configureSettingsPage">) {
    const resolved = this.readOwner(input);
    if (resolved.status === "error") return resolved;
    const instance = this.instances.get(input.instanceId);
    if (!isAttachedInstance(instance, resolved.owner, this.instances) ||
        !("entry" in instance) || !instance.settingsPage || instance.settingsPage.saving) {
      return failure("plugin_page_instance_unavailable");
    }
    const validateSettingsPage = () => {
      const current = this.readOwner(input);
      if (current.status !== "ok" || !isAttachedInstance(instance, current.owner, this.instances) || !this.isLive(instance)) {
        throw new Error("Plugin settings page is no longer available");
      }
    };
    instance.settingsPage.saving = true;
    try {
      // 安装与配置共用写锁。等待锁期间关闭、撤权或重装都不能把提交改投到同 ID 的新安装。
      validateSettingsPage();
      await configureZCodePlugin({
        options: input.options,
        clearOptionKeys: input.clearOptionKeys,
        credentialOptionKeys: input.credentialOptionKeys,
        scope: input.scope,
        pluginId: instance.pluginId,
        pluginStorageRoot: this.runtime.storageRoot,
        env: this.runtime.env,
        workingDirectory: instance.workspace.workspacePath,
        workspaceIdentity: instance.workspace.workspaceIdentity,
        validateSettingsPage,
      });
      return { status: "saved" as const };
    } catch {
      return failure("plugin_page_instance_unavailable");
    } finally {
      instance.settingsPage.saving = false;
    }
  }

  async listSections(input: NativePluginPageClientInput & { pluginId?: string | undefined; slot?: ZCodeNativePluginWorkspaceSectionSlot | undefined; installedPluginId?: string | undefined }) {
    // `plugins.detail` 必须点名被查看的已安装插件；其它槽位不接受该字段。
    const installedTarget = installedDetailTarget(input);
    if (installedTarget === null) return failure("plugin_page_instance_invalid");
    const ready = await this.readyOwner(input, true);
    if (ready.status === "error") return ready;
    const sections: NativePluginPageListing[] = [];
    for (const candidate of this.sectionCandidates(ready.owner, installedTarget ?? input.pluginId, input.slot)) {
      if (sections.length >= this.limits.maxListedPages) break;
      try {
        withTemporaryBinding(this.runtime, ready.owner, candidate, () => undefined);
      } catch {
        continue;
      }
      const { pluginId, contributionId, title } = candidate;
      sections.push({ pluginId, contributionId, title });
    }
    return { status: "listedSections" as const, sections };
  }

  async openSection(input: NativePluginPageOpenInput) {
    const outcome = await this.openSurface(input, "section");
    if (outcome.status === "error") return outcome;
    const { instance } = outcome;
    if (!("section" in instance)) return failure("plugin_page_instance_unsupported");
    const { contributionId, pluginId, title, view, actions, settingsEvents } = instance.section;
    const allowedActions = actions.filter((action) => this.sectionActionAvailable(instance, action)).map(({ id }) => id);
    return {
      status: "openedSection" as const,
      instance: {
        contributionId, pluginId, title, view, actionIds: actions.map(({ id }) => id), allowedActions, settingsEvents, instanceId: instance.instanceId, generation: instance.binding.generation,
        // 重复打开命中额度已用尽的实例：首帧就告诉客户端只能显式重开。
        ...(instance.settledCommands.size >= MAX_SECTION_COMMANDS ? { renewRequired: true as const } : {}),
      },
    };
  }

  async invokeSection(input: NativePluginPageCloseInput & { actionId: string; commandId: string; input?: unknown }) {
    const result = (
      outcome: "ok" | "rejected" | "error",
      renewRequired = false,
      receipt?: NativePluginPageSectionReceipt,
    ): NativePluginPageSectionResult => ({
      status: "sectionAction" as const,
      outcome,
      ...(renewRequired ? { renewRequired: true as const } : {}),
      ...(receipt ? { receipt } : {}),
    });
    const resolved = this.readOwner(input);
    if (resolved.status === "error") return result("rejected");
    const instance = this.instances.get(input.instanceId);
    if (!isAttachedInstance(instance, resolved.owner, this.instances) || !("section" in instance) ||
      !this.isLive(instance)) return result("rejected");
    const exhausted = () => instance.settledCommands.size >= MAX_SECTION_COMMANDS;
    // 同一 `commandId` 已经结算过：原样回放那一次的终态（含回执），不再发帧、不占新额度。
    const settled = instance.settledCommands.get(input.commandId);
    if (settled) return settled;
    if (instance.invoking) return result("rejected");
    // 额度满：实例保持只读，不淘汰旧记录；回执让客户端显式重开，不自动重试。
    if (exhausted()) return result("rejected", true);
    const action = instance.section.actions.find(({ id }) => id === input.actionId);
    if (!action) return result("rejected");
    const target = sectionActionTarget(action, instance.section.slot);
    const patch = target === "write" && instance.hostPreferencesWrite
      ? parseSectionPatch(instance.section.view, action.id, input.input)
      : undefined;
    // 待办完成只接受表单里的显式 `todoId`：不经 runner，也不经 hostRead。
    const todoId = target === SECTION_TODOS_COMPLETE_TARGET
      ? parseSectionTodoId(instance.section.view, action.id, input.input)
      : undefined;
    // 会话行的单会话写：目标取实例冻结的选中行，载荷里没有目标字段。
    const sessionWrite = target === SECTION_SESSION_METADATA_TARGET
      ? this.parseSectionSessionWrite(instance, action, input.input)
      : target === SECTION_SESSION_CREATE_TARGET && this.writeSessionMetadata && !instance.sectionRunnerBlocked
        ? parseSectionSessionCreateInput(instance.section.view, action.id, input.input)
        : undefined;
    const runnerTarget = target !== undefined && target !== "write" && target !== SECTION_TODOS_COMPLETE_TARGET &&
      target !== SECTION_SESSION_METADATA_TARGET && target !== SECTION_SESSION_CREATE_TARGET;
    const runner = runnerTarget && this.sectionActionAvailable(instance, action)
      ? this.bindSectionRunner(instance)?.runner
      : undefined;
    if (!runner && !(patch && this.writeHostPreferences) && !(todoId && this.writeWorkspaceTodo) && !sessionWrite) {
      return result("rejected");
    }
    let writeBinding: NativePluginBinding | undefined;
    let runBinding: NativePluginBinding | undefined;
    try {
      if (patch) writeBinding = this.issueSectionBinding(instance, SETTINGS_WRITE);
      else if (todoId) writeBinding = this.issueSectionBinding(instance, PLUGIN_UI_WORKSPACE_TODOS_COMPLETE_CAPABILITY);
      else if (sessionWrite?.action === SESSION_CREATE_CAPABILITY) {
        [writeBinding, runBinding] = this.issueSessionCreateBindings(instance);
      } else if (sessionWrite) {
        writeBinding = this.issueSessionWriteBinding(instance, sessionWrite.action, sessionWrite.sessionId);
      }
    } catch {
      return result("rejected");
    }
    // 本次真实组件提交的 ID 在副作用之前消耗，重复或迟到的 RPC 拿到那一次的终态，不重写领域。
    instance.invoking = true;
    const settle = (value: NativePluginPageSectionResult): NativePluginPageSectionResult => {
      // 这一条也占用额度：第 64 次结算立即提示续期，并保留全部旧终态供同实例重试。
      const terminal = instance.settledCommands.size + 1 === MAX_SECTION_COMMANDS
        ? { ...value, renewRequired: true as const }
        : value;
      instance.settledCommands.set(input.commandId, terminal);
      return terminal;
    };
    try {
      if (runner) await runner.invoke(action.id, input.input);
      else if (todoId && writeBinding) {
        // 直接写帧只有一个终态：完成返回 ok，投影拒绝或写路径失败返回 error，期间失效返回 rejected。
        return settle(result(await this.commitSectionTodo(instance, todoId, writeBinding)));
      } else if (sessionWrite && writeBinding) {
        // 回执只在领域确有过一次派发时出现：`rejected` 且没有回执就是「这一次没跑」。
        const settledWrite = await this.commitSectionSessionMetadata(instance, sessionWrite, writeBinding, input.commandId, runBinding);
        return settle(result(settledWrite.outcome, false, settledWrite.receipt));
      } else if (!(patch && await this.writeHostPreferences?.(patch))) return settle(result("error"));
      return settle(result(this.isLive(instance) ? "ok" : "rejected"));
    } catch {
      return settle(result("error"));
    } finally {
      instance.invoking = false;
      if (writeBinding) this.runtime.authority.releaseBinding(writeBinding.bindingId);
      if (runBinding) this.runtime.authority.releaseBinding(runBinding.bindingId);
    }
  }

  private sectionActionAvailable(instance: Extract<PageInstance, { section: SectionCandidate }>, action: PluginUiActionDeclaration) {
    const target = sectionActionTarget(action, instance.section.slot);
    // 同一槽位可以有多条读授权（项目行：整份快照 + 显式分页），按动作自己的 `requires` 选定；
    // 没有读口的能力（目录未宣告可用或 Host 未注入）不在这里放行。
    const readTarget = workspaceSectionReadCapabilities(instance.section.slot)
      .find((capability) => capability === target);
    if (target !== "write" && instance.sectionRunnerBlocked) return false;
    // 会话行的单会话写：实例必须冻结了目标、写端口已注入，且会话作用域的授权仍成立。
    if (target === SECTION_SESSION_METADATA_TARGET) {
      const capability = sessionWriteCapability(action);
      const sessionId = frozenSessionId(instance);
      if (!capability || !sessionId || !this.writeSessionMetadata) return false;
      let binding: NativePluginBinding | undefined;
      try {
        binding = this.issueSessionWriteBinding(instance, capability, sessionId);
        return true;
      } catch {
        return false;
      } finally {
        if (binding) this.runtime.authority.releaseBinding(binding.bindingId);
      }
    }
    if (target === PLUGIN_UI_PLUGIN_SETTINGS_READ_CAPABILITY || target === PLUGIN_UI_PLUGIN_SETTINGS_WRITE_CAPABILITY) {
      if (instance.binding.scope.kind !== "workspace" || !this.capabilitySupported(target) || !instance.section.hasRunner) return false;
      // 私有存储动作复用下方的执行与读写授权校验，目录禁用时在启动 runner 前收口。
    }
    if (target === PLUGIN_UI_PLUGIN_SETTINGS_READ_CAPABILITY ||
        target === PLUGIN_UI_PLUGIN_SETTINGS_WRITE_CAPABILITY ||
        target === "write" && instance.hostPreferencesWrite && this.writeHostPreferences ||
        target === SECTION_TODOS_COMPLETE_TARGET && this.writeWorkspaceTodo ||
        target === SECTION_SESSION_CREATE_TARGET && this.writeSessionMetadata && instance.binding.scope.kind === "workspace" ||
        target === SECTION_DETAIL_RUNNER_TARGET && instance.section.hasRunner ||
        target === "settingsRunner" && instance.section.hasRunner ||
        target === "modelsRunner" && instance.section.hasRunner ||
        target === "gitRunner" && instance.section.hasRunner && this.readWorkspaceGit ||
        target === "filesRunner" && instance.section.hasRunner && this.readWorkspaceFiles ||
        readTarget && instance.section.hasRunner && this.resolveSectionReader(readTarget)) {
      const bindings: NativePluginBinding[] = [];
      try {
        for (const id of action.requires) bindings.push(this.issueSectionBinding(instance, id));
        return true;
      } catch {
        return false;
      } finally {
        for (const binding of bindings) this.runtime.authority.releaseBinding(binding.bindingId);
      }
    }
    return false;
  }

  private resolveSectionReader(capability: WorkspaceSectionReadCapability) {
    if (capability === "session.list") return this.readSessionList;
    if (capability !== "projects.read" && capability !== PLUGIN_UI_PROJECTS_LIST_CAPABILITY) {
      return this.workspaceTaskReaders?.[capability];
    }
    if (capability === PLUGIN_UI_PROJECTS_LIST_CAPABILITY) {
      const readPage = this.readProjectsPage;
      // 目录已登记 ID、但还没在真实验收后宣告可用：不注入读口，授权不能绕过这一点。
      if (!readPage || !this.capabilitySupported(PLUGIN_UI_PROJECTS_LIST_CAPABILITY)) return undefined;
      return ((_workspace: NativePluginPageWorkspace, input: unknown, signal: AbortSignal) => {
        // 区块读选择器就是分页选择器本身（修订号 + 页位置），帧上的 `page` 包装由适配器加。
        const page = zcodeNativePluginProjectsPageRequestSchema.parse(input);
        return readPage(page, signal);
      });
    }
    const readProjects = this.readProjects;
    return readProjects && ((_workspace: NativePluginPageWorkspace, input: unknown, signal: AbortSignal) => {
      // 整份快照只接受空选择器：显式分页不能落到这条读面上。
      zcodeNativePluginProjectsSnapshotParamsSchema.parse(input);
      return readProjects(signal);
    });
  }

  private issueSectionBinding(instance: PageInstance, id: string): NativePluginBinding {
    const binding = this.runtime.issueBinding({
      attachmentId: instance.attachmentId,
      contributionId: instance.contributionId,
      pluginId: instance.pluginId,
      scope: instance.binding.scope,
      target: { family: "capability", id, version: PLUGIN_UI_CONTRACT_VERSION },
    });
    try {
      if (!sameInstanceGeneration(instance.binding, binding)) throw new Error("Plugin section binding changed");
      this.runtime.authority.verifyBinding(binding);
      return binding;
    } catch (error) {
      this.runtime.authority.releaseBinding(binding.bindingId);
      throw error;
    }
  }

  private issueSessionCreateBindings(instance: PageInstance): [NativePluginBinding, NativePluginBinding] {
    if (instance.binding.scope.kind !== "workspace") throw new Error("Session creation requires a workspace binding");
    const run = this.issueSectionBinding(instance, PLUGIN_UI_WORKSPACE_SECTION_RUN_CAPABILITY);
    try {
      return [this.issueSectionBinding(instance, SESSION_CREATE_CAPABILITY), run];
    } catch (error) {
      this.runtime.authority.releaseBinding(run.bindingId);
      throw error;
    }
  }

  /**
   * 直接写帧（`workspace.todos.complete`）的一次提交。
   *
   * 归属、`commandId` 去重与写授权复核已在调用方完成；这里只做「绑定复核 → 一次写帧 → 回执前复核」。
   * 写入前复核失败不产生副作用；写入期间撤权、断开、换代或关闭时取消在途帧并丢弃结果（按 rejected
   * 结算），不重试也不补发第二帧。写帧的三种终态由 Host 投影给出，CLI 不重新解释稳定码。
   */
  private async commitSectionTodo(
    instance: Extract<PageInstance, { section: SectionCandidate }>,
    todoId: string,
    binding: NativePluginBinding,
  ): Promise<"ok" | "rejected" | "error"> {
    const write = this.writeWorkspaceTodo;
    if (!write) return "rejected";
    try {
      this.runtime.authority.verifyBinding(binding);
    } catch {
      return "rejected";
    }
    const controller = new AbortController();
    instance.sectionWrite = controller;
    let outcome: unknown;
    try {
      // 目标工作区只取本实例认证过的那一份：帧里的路径不参与寻址。
      outcome = await write(instance.workspace, todoId, controller.signal);
    } catch {
      return controller.signal.aborted ? "rejected" : "error";
    } finally {
      if (instance.sectionWrite === controller) delete instance.sectionWrite;
    }
    // 回执前复核：撤权、换代、断开或关闭期间写下的结果不再交付。
    try {
      this.runtime.authority.verifyBinding(binding);
    } catch {
      return "rejected";
    }
    return isCompletedTodoWrite(outcome) ? "ok" : "error";
  }

  /**
   * 会话元数据写入的一次提交。创建只使用工作区绑定，会话行写使用冻结目标。
   *
   * 归属、`commandId` 去重与目标冻结都在调用方完成；这里只做「绑定复核 → 一次写帧 → 回执前复核」。
   * 目标会话只取实例冻结的那一行，载荷里没有目标字段；写入期间撤权、换代、会话租约轮换、断开或
   * 关闭时取消在途帧，不重试也不补发第二帧。帧一旦发出，终止结果就不再由本端假定：只有帧自己报
   * `rejected`/`unavailable`（未进入领域）才照实结算，其余一律按终态未确认（`unknown`）交付。
   */
  private async commitSectionSessionMetadata(
    instance: Extract<PageInstance, { section: SectionCandidate }>,
    request: SectionSessionWrite,
    binding: NativePluginBinding,
    commandId: string,
    runBinding?: NativePluginBinding,
  ): Promise<{ outcome: "ok" | "rejected" | "error"; receipt?: NativePluginPageSectionReceipt }> {
    const write = this.writeSessionMetadata;
    if (!write) return { outcome: "rejected" };
    const verifyBindings = () => {
      this.runtime.authority.verifyBinding(binding);
      if (runBinding) this.runtime.authority.verifyBinding(runBinding);
    };
    try {
      verifyBindings();
    } catch {
      return { outcome: "rejected" };
    }
    const controller = new AbortController();
    instance.sectionWrite = controller;
    let outcome: unknown;
    try {
      outcome = await write(instance.workspace, {
        ...request,
        binding: { bindingId: binding.bindingId, generation: binding.generation },
        commandId,
      }, controller.signal);
    } catch {
      // 帧可能已经发出：超时、断开与取消都不证明未派发，只能报终态未确认。
      return { outcome: "error", receipt: { status: "unknown" } };
    } finally {
      if (instance.sectionWrite === controller) delete instance.sectionWrite;
    }
    const settled = settleSectionSessionWrite(outcome);
    // 回执前复核：撤权、换代、会话租约轮换、断开或关闭期间写下的结果不再交付。
    try {
      verifyBindings();
      if (this.isLive(instance)) return settled;
    } catch {
      // 绑定已失效：只允许帧自己声明的「未进入领域」结论继续交付。
    }
    return settled.outcome === "rejected"
      ? settled
      : { outcome: "error", receipt: { status: "unknown" } };
  }

  /**
   * 会话行写动作的解析：目标必须是打开时按活动租约冻结的那一行，且该作用域的租约仍在；
   * 载荷只取表单声明的字段（`title` / `unread`(+`expectedUnreadAt`) / `pinned` / `archived` /
   * `confirmDelete: true`），没有目标字段。
   */
  private parseSectionSessionWrite(
    instance: Extract<PageInstance, { section: SectionCandidate }>,
    action: PluginUiActionDeclaration,
    raw: unknown,
  ): (SectionSessionMetadataWrite & { sessionId: string }) | undefined {
    const capability = sessionWriteCapability(action);
    const sessionId = frozenSessionId(instance);
    if (!capability || !sessionId || !this.writeSessionMetadata) return undefined;
    // 目标仍由活动租约支撑：打开时冻结的那一行必须还是这个作用域的活会话，动作时不重新解析选中行。
    if (!this.runtime.authority.readLease({ kind: "session", sessionId, workspaceKey: instance.workspaceKey })) {
      return undefined;
    }
    const payload = parseSectionSessionMetadataInput(instance.section.view, action.id, capability, raw);
    return payload ? { ...payload, sessionId } : undefined;
  }

  /**
   * 会话作用域的写绑定：与展示绑定同附件、同安装代次，并挂在**声明这条动作的贡献**上
   * （`contributionId`）。签发时运行时按显式窄规则复核：贡献仍在当前装配代次、仍是
   * `session.row`、且这一项能力由一条 `access: "write"` + `gesture: true`、`requires` 恰好一项的
   * 动作声明——不从附件或工作区租约「顺带」推导授权。
   *
   * 这条绑定授权的是 Host 侧的领域写（`renameTask`/`setTaskUnread`/`setTaskPinned`/
   * `archiveTask`/`unarchiveTask`，以及删除已归档的批量 `deleteArchivedTasks`），不交给插件代码执行；
   * 实例与装配代次仍由 `sameInstanceAssembly` 与绑定复核逐项钉住。
   */
  private issueSessionWriteBinding(
    instance: Extract<PageInstance, { section: SectionCandidate }>,
    capability: SectionSessionMetadataWrite["action"],
    sessionId: string,
  ): NativePluginBinding {
    const binding = this.runtime.issueBinding({
      attachmentId: instance.attachmentId,
      contributionId: instance.contributionId,
      pluginId: instance.pluginId,
      scope: { kind: "session", sessionId, workspaceKey: instance.workspaceKey },
      target: { family: "capability", id: capability, version: PLUGIN_UI_CONTRACT_VERSION },
    });
    try {
      if (!sameInstanceAssembly(instance.binding, binding)) throw new Error("Plugin section binding changed");
      this.runtime.authority.verifyBinding(binding);
      return binding;
    } catch (error) {
      this.runtime.authority.releaseBinding(binding.bindingId);
      throw error;
    }
  }

  /** 取消本实例在途的直接写帧；没有在途写帧时是 no-op。 */
  private abortSectionWrite(instance: PageInstance): void {
    const controller = "section" in instance ? instance.sectionWrite : undefined;
    if (controller) controller.abort();
  }

  private sectionCandidates(owner: PageOwner, pluginId: string | undefined, slot: SectionCandidate["slot"] = SETTINGS_SECTION_SLOT): SectionCandidate[] {
    const app = slot === SETTINGS_SECTION_SLOT;
    const viewCapability = app ? PLUGIN_UI_SETTINGS_SECTION_VIEW_CAPABILITY : PLUGIN_UI_WORKSPACE_SECTION_VIEW_CAPABILITY;
    const runCapability = app ? PLUGIN_UI_SETTINGS_SECTION_RUN_CAPABILITY : PLUGIN_UI_WORKSPACE_SECTION_RUN_CAPABILITY;
    // 事件由槽位决定，声明只决定「这个贡献要不要订阅」：别的槽位的事件不会被借用。
    const changes = Object.hasOwn(SECTION_WORKSPACE_CHANGES, slot) ? SECTION_WORKSPACE_CHANGES[slot] : undefined;
    const generations = this.runtime.listAssembledContributions(owner.workspaceKey).filter((entry) => !pluginId || entry.pluginId === pluginId);
    return generations.flatMap((generation) => generation.contributions.flatMap((entry) => {
      if (!isPluginUiContribution(entry) || entry.slot !== slot || entry.scope !== (app ? "app" : "workspace") ||
          !entry.capabilities.includes(viewCapability)) return [];
      const resolution = resolvePluginUiContribution({ contribution: entry, host: { kindVersion: PLUGIN_UI_KIND_VERSION, renderers: ["native"] } });
      if (resolution.status === "unsupported" || resolution.declaration.renderer !== "native") return [];
      return [{
        pluginId: generation.pluginId, contributionId: entry.id, title: entry.title ?? entry.id, slot,
        view: resolution.declaration.view, viewId: generation.viewId,
        actions: entry.actions,
        settingsEvents: app && entry.capabilities.includes(APP_PAGE_SETTINGS_READ_CAPABILITY_ID) && entry.subscriptions.includes(APP_PAGE_SETTINGS_CHANGED_EVENT_ID),
        ...(changes && entry.subscriptions.includes(changes.event) ? { workspaceChanges: changes } : {}),
        hasRunner: Boolean(entry.runner && entry.capabilities.includes(runCapability)),
      }];
    })).sort((a, b) => a.pluginId.localeCompare(b.pluginId) || a.contributionId.localeCompare(b.contributionId));
  }

  private async openSurface(input: NativePluginPageOpenInput, surface: "page" | "section", settingsViewId?: string) {
    // 已安装插件详情只接受与贡献插件相等的目标；缺目标或目标错位都不签发实例。
    const installedTarget = installedDetailTarget(input);
    if (installedTarget === null || (installedTarget !== undefined && installedTarget !== input.pluginId)) {
      return failure("plugin_page_instance_invalid");
    }
    const ready = await this.readyOwner(input, Boolean(input.slot) || settingsViewId !== undefined);
    if (ready.status === "error") return ready;
    const { owner } = ready;
    // 选中会话只在 `session.row` 的打开里冻结：先按本附件工作区 key 核对活动 owner 租约，
    // 再签发实例。核对失败不签发只带部分目标的实例；旧客户端不带该字段时保持只展示。
    const selectedSession = this.freezeSessionRow(owner, input);
    if (selectedSession.status === "error") return selectedSession;
    // 选中成员只在 `project.menu` 的打开里冻结：CLI 没有目录，因此只做有界文本检查，
    // 既不解析地址也不校验成员是否仍在目录里。
    const selectedMember = freezeProjectMember(input);
    if (selectedMember.status === "error") return selectedMember;

    const generation = this.runtime
      .listAssembledContributions(owner.workspaceKey)
      .find((entry) => entry.pluginId === input.pluginId);
    // 插件没有被装配（未安装、未启用、撤权后退役）：与「贡献不存在」区分开。
    if (!generation) return failure("plugin_page_instance_unavailable");
    if (settingsViewId !== undefined && settingsViewId !== generation.viewId) return failure("plugin_page_instance_stale");
    const candidates = surface === "page"
      ? collectCandidates([generation], settingsViewId === undefined ? APP_PAGE_SLOT : SETTINGS_PAGE_SLOT)
      : this.sectionCandidates(owner, input.pluginId, input.slot);
    const candidate = candidates.find(
      (entry) => entry.contributionId === input.contributionId,
    );
    if (!candidate) return failure("plugin_page_instance_unsupported");

    const existing = this.findExisting(owner, input);
    if (existing) {
      // 只在冻结目标一致时复用；换了选中行或选中成员就摘除旧实例再按本次目标签发，不并行留两份。
      if (
        this.isLive(existing) && existing.binding.viewId === candidate.viewId &&
        frozenSessionId(existing) ===
          (selectedSession.status === "frozen" ? selectedSession.sessionId : undefined) &&
        frozenMemberId(existing) ===
          (selectedMember.status === "frozen" ? selectedMember.memberId : undefined)
      ) {
        return { status: "ok" as const, instance: existing };
      }
      this.teardown(existing);
    }
    if (this.instances.size >= this.limits.maxInstances) {
      return failure("plugin_page_instance_limit");
    }

    let binding: NativePluginBinding;
    try {
      binding = this.runtime.issueBinding({
        attachmentId: owner.attachmentId,
        contributionId: candidate.contributionId,
        pluginId: input.pluginId,
        scope: displayScope(owner, candidate),
        target: displayTarget(candidate),
      });
    } catch (error) {
      return failure(instanceErrorCode(error));
    }
    // 装配在本次请求中换代时，绑定的副本与发现到的候选不是同一代：不交付混代句柄。
    if (binding.viewId !== candidate.viewId) {
      this.runtime.authority.releaseBinding(binding.bindingId);
      return failure("plugin_page_instance_stale");
    }

    const instance: PageInstance = {
      attachment: owner.attachment,
      attachmentId: owner.attachmentId,
      binding,
      closed: false,
      connectionGeneration: owner.connectionGeneration,
      contributionId: candidate.contributionId,
      instanceId: randomUUID(),
      pluginId: input.pluginId,
      ...("entry" in candidate ? { entry: candidate.entry, token: createInstanceToken(),
        ...(settingsViewId === undefined ? {} : { settingsPage: { saving: false } }),
      } : {
        section: candidate,
        settledCommands: new Map<string, NativePluginPageSectionResult>(),
        invoking: false,
        hostPreferencesWrite: input.hostPreferencesWrite === true,
        ...(selectedSession.status === "frozen"
          ? { sessionRow: { leaseId: selectedSession.leaseId, sessionId: selectedSession.sessionId } }
          : {}),
        ...(selectedMember.status === "frozen"
          ? { projectMenu: { memberId: selectedMember.memberId } }
          : {}),
      }),
      workspaceKey: owner.workspaceKey,
      workspace: owner.workspace,
    };
    this.instances.set(instance.instanceId, instance);
    return { status: "ok" as const, instance };
  }

  /**
   * 关闭本次实例：只接受同一附件与工作区的句柄，别的调用方拿到 ID 也关不掉别人的页面
   * （回答与「不存在的实例」完全相同，不确认存在性）。幂等边界由「摘除即不再可寻址」给出。
   */
  close(raw: unknown): NativePluginPageCloseOutcome {
    const input = parseCloseInput(raw);
    if (!input) return failure("plugin_page_instance_invalid");
    const owner = this.readOwner(input);
    if (owner.status === "error") return owner;
    const instance = this.instances.get(input.instanceId);
    if (!isAttachedInstance(instance, owner.owner, this.instances)) {
      return failure("plugin_page_instance_detached");
    }
    this.teardown(instance);
    return { status: "closed" };
  }

  /**
   * 复制文本的活体复核（task 4.6）：渲染确认条之前的只读控制操作。
   *
   * 只回答「这条已认证连接上的这个页面实例，此刻是否仍然逐目标授予 `app` 作用域的
   * `platform.copy-text`」：实例仍需属同一附件/连接代次/工作区、仍是页面实例、仍存活，且目录可用、
   * 该贡献自己声明、逐目标授予复核通过（与 `open` 投影用的是同一份 `copyTextIntents`）。
   * 不签发实例令牌、不改实例、不消费额度、不登记附件，也不缓存结论。
   */
  recheckCopyText(raw: unknown): NativePluginPageCopyTextRecheckOutcome {
    const denied: NativePluginPageCopyTextRecheckOutcome = {
      authorized: false,
      status: "copyTextRecheck",
    };
    const input = parseCloseInput(raw);
    if (!input || this.disposed) return denied;
    const owner = this.readOwner(input);
    if (owner.status === "error") return denied;
    const instance = this.instances.get(input.instanceId);
    if (!isAttachedInstance(instance, owner.owner, this.instances)) return denied;
    // 复制只属于页面实例：区块实例没有 `open` 投影，也没有第二条宣告路径。
    if (!("token" in instance) || instance.settingsPage) return denied;
    if (!this.isLive(instance)) return denied;
    return this.copyTextIntents(instance).length === 0
      ? denied
      : { authorized: true, status: "copyTextRecheck" };
  }

  /**
   * 选择票据的身份读取口（task 4.6）：只读，不改实例、不签发绑定，也不代替授权。
   *
   * 实例已关闭、换了附件/工作区/连接代次、插件 id 或渲染面不符、绑定不再活时一律读不到；
   * 这里回答「这条连接的当前实例是哪一个」，能力授权与逐目标授予仍由 `verify` 复核同一份绑定。
   */
  readSelectionInstance(
    input: NativePluginPageSelectionInstanceInput,
  ): NativePluginPageSelectionInstance | undefined {
    if (this.disposed) return undefined;
    const owner = this.readOwner(input);
    if (owner.status === "error") return undefined;
    const instance = this.instances.get(input.instanceId);
    if (!isAttachedInstance(instance, owner.owner, this.instances)) return undefined;
    if (instance.pluginId !== input.pluginId) return undefined;
    const surface = "section" in instance ? "section" : "page";
    if (surface !== input.surface || ("entry" in instance && instance.settingsPage)) return undefined;
    if (!this.isLive(instance)) return undefined;
    if (input.requireOpenDeclaration && (
      !("token" in instance) || !this.declaresPageCapability(instance, PLUGIN_UI_PLATFORM_OPEN_WORKSPACE_FILE_CAPABILITY)
    )) return undefined;
    return {
      bindingGeneration: instance.binding.generation,
      bindingId: instance.binding.bindingId,
      instanceId: instance.instanceId,
      pluginId: instance.pluginId,
      surface,
    };
  }

  /**
   * 令牌资源入口：传输层把 URL 映射成「实例 + 令牌 + 包内相对路径」后调用这里。
   * 字节只经 `NativePluginPageAssetResolver` 从冻结绑定的不可变安装副本交付，
   * 因此越界路径、跨插件/跨贡献访问、旧令牌与换代后的旧 URL 都得到同一个拒绝。
   */
  async read(raw: unknown): Promise<NativePluginPageAssetOutcome> {
    const input = parseReadInput(raw);
    if (!input) return failure("plugin_page_instance_denied");
    const instance = this.instances.get(input.instanceId);
    if (!instance || instance.closed || !("token" in instance)) return failure("plugin_page_instance_denied");
    if (!sameToken(instance.token, input.token)) return failure("plugin_page_instance_denied");

    let asset: NativePluginPageAsset;
    try {
      asset = await this.resolver.read({
        binding: instance.binding,
        contributionId: instance.contributionId,
        relativePath: input.relativePath,
        ...(input.maxBytes === undefined ? {} : { maxBytes: input.maxBytes }),
        ...(input.signal === undefined ? {} : { signal: input.signal }),
      });
    } catch (error) {
      // 调用方主动取消保留 `AbortError`：传输层要能区分取消与拒绝。
      if (isAbortError(error)) throw error;
      return failure("plugin_page_instance_denied");
    }

    // 读取期间实例被关闭或摘除：不交付在途字节（绑定复核已由解析器完成）。
    if (instance.closed || this.instances.get(instance.instanceId) !== instance) {
      return failure("plugin_page_instance_denied");
    }
    return { asset, status: "ok" };
  }

  /**
   * 进程退出：摘除全部实例并退订关闭挂钩。
   */
  dispose(): Promise<void> {
    if (this.disposePromise) return this.disposePromise;
    this.disposed = true;
    this.unsubscribe();
    for (const instance of [...this.instances.values()]) this.teardown(instance);
    this.disposePromise = Promise.all([this.awaitRunnerClosures(), this.workspaceChanges?.dispose()]).then(() => undefined);
    return this.disposePromise;
  }

  /**
   * Host 私有同步入口：`app.settings.changed` 事件线的订阅、投递、ACK 与释放。
   *
   * 授权与队列的唯一所有者是本注册表。每条命令都先用认证附件与实例重新核对连接、工作区、
   * 连接代次与实例身份，再同步复核展示绑定和读取绑定；该方法内没有 await，
   * 所以「放行响应」就是披露决策本身。调用方不能靠它等待装配或唤醒会话。
   */
  settings(command: NativePluginPageSettingsCommand): NativePluginPageSettingsOutcome {
    if (this.disposed) return unavailable;
    if (!isSettingsCommand(command)) return unavailable;
    const resolved = this.readOwner(command);
    if (resolved.status === "error") return unavailable;
    const instance = this.instances.get(command.instanceId);
    if (!isAttachedInstance(instance, resolved.owner, this.instances) || ("entry" in instance && instance.settingsPage)) return unavailable;
    switch (command.action) {
      case "subscribe":
        return this.subscribeSettings(instance);
      case "offer":
        return this.offerSettings(instance, command.event);
      case "ack":
        return this.ackSettings(instance, command.sequence);
      case "release":
        return this.releaseSettings(instance);
    }
  }

  /**
   * 生命周期关闭挂钩：附件 detach 与 Host dispose 回收对应实例。
   * `app.page` 实例绑定 `app` 作用域，不随会话结束失效；只有冻结了该会话的
   * `session.row` 实例在会话 owner 结束时一并摘除，不把目标留给下一次打开。
   */
  private handleClose(event: NativePluginRuntimeCloseEvent): void | Promise<void> {
    if (event.kind === "dispose") return this.dispose();
    if (event.kind !== "attachment" && event.kind !== "grantsRevoked" && event.kind !== "session") return;
    for (const instance of [...this.instances.values()]) {
      if (event.kind === "attachment" && instance.attachmentId === event.attachmentId) {
        this.teardown(instance);
      } else if (event.kind === "session" && instance.workspaceKey === event.workspaceKey &&
        frozenSessionId(instance) === event.sessionId) {
        this.teardown(instance);
      } else if (event.kind === "grantsRevoked" && instance.pluginId === event.pluginId &&
        ("section" in instance || instance.settingsPage)) {
        if (!this.isLive(instance)) this.teardown(instance);
        else if (instance.settings && !this.verifySettings(instance, instance.settings)) this.closeSettings(instance);
        else if (instance.sectionRunner) {
          try {
            for (const binding of instance.sectionRunner.bindings) this.runtime.authority.verifyBinding(binding);
          } catch {
            this.closeSectionRunner(instance);
          }
        }
      }
    }
    return this.awaitRunnerClosures();
  }

  private trackRunnerClose(closing: Promise<void>) {
    this.runnerClosures.add(closing);
    void closing.then(() => { this.runnerClosures.delete(closing); });
  }

  private async awaitRunnerClosures() {
    await Promise.all(this.runnerClosures);
  }

  /**
   * 认证入口：远端工作区不可用，附件 id 由连接与工作区派生，连接代次必须仍是 Host 记录的
   * 当前值，附件本身必须属于本 Host 且工作区一致。识别出的工作区 key 只来自认证附件。
   */
  private readOwner(input: NativePluginPageClientInput): OwnerResult {
    if (isUnsupportedNativePluginScope(input.workspace)) {
      return failure("plugin_page_instance_unsupported");
    }
    const canonicalWorkspaceKey = workspaceKey(
      input.workspace.workspaceIdentity,
      input.workspace.workspacePath,
    );
    const attachmentId = attachmentIdFor(input.connectionAttachmentId, input.workspace);
    // 旧连接迟到的请求不能驱动新连接的实例：代次必须是 Host 记录的活动值。
    if (
      this.runtime.clientAttachments.readConnectionGeneration(attachmentId) !==
      input.connectionGeneration
    ) {
      return failure("plugin_page_instance_detached");
    }
    const attachment = this.runtime.authority.readAttachment(attachmentId);
    if (
      !attachment ||
      attachment.hostId !== this.runtime.hostId ||
      attachment.attachmentId !== attachmentId ||
      attachment.workspaceKey !== canonicalWorkspaceKey
    ) {
      return failure("plugin_page_instance_detached");
    }
    return {
      owner: {
        attachment,
        attachmentId,
        connectionGeneration: input.connectionGeneration,
        workspaceKey: canonicalWorkspaceKey,
        workspace: input.workspace,
      },
      status: "ok",
    };
  }

  /**
   * 认证 + 装配就绪：首次打开等当前装配完成，再复核附件与连接代次仍是同一份。
   * 等待期间发生的 detach、重连或换代不进入目录与实例签发。
   */
  private async readyOwner(input: NativePluginPageClientInput, refresh = false): Promise<OwnerResult> {
    if (this.disposed) return failure("plugin_page_instance_unavailable");
    const resolved = this.readOwner(input);
    if (resolved.status === "error") return resolved;
    const { owner } = resolved;
    if (refresh) {
      // 安装和授权可能晚于会话装配。区块目录按已认证附件的工作区读取当前安装。
      await this.runtime.prepare({ workspaceKey: owner.workspaceKey, workspacePath: input.workspace.workspacePath });
    } else {
      await this.runtime.waitForAssembly();
    }
    if (this.disposed) return failure("plugin_page_instance_unavailable");
    if (
      this.runtime.authority.readAttachment(owner.attachmentId) !== owner.attachment ||
      this.runtime.clientAttachments.readConnectionGeneration(owner.attachmentId) !==
        owner.connectionGeneration
    ) {
      return failure("plugin_page_instance_detached");
    }
    return resolved;
  }

  private findExisting(
    owner: PageOwner,
    input: NativePluginPageOpenInput,
  ): PageInstance | undefined {
    for (const instance of this.instances.values()) {
      if (
        instance.attachmentId === owner.attachmentId &&
        instance.workspaceKey === owner.workspaceKey &&
        instance.pluginId === input.pluginId &&
        instance.contributionId === input.contributionId
      ) {
        return instance;
      }
    }
    return undefined;
  }

  /**
   * `session.row` 的选中会话冻结。只接受本附件工作区 key 上仍登记的活动 owner 租约：
   * 租约键按（工作区 key，会话 ID）精确匹配，别的身份、别的会话与已关闭会话都不命中。
   * 这里不读渲染器或 Host 的“当前选中行”，也不在动作时重新解析目标。
   */
  private freezeSessionRow(
    owner: PageOwner,
    input: NativePluginPageOpenInput,
  ):
    | { status: "none" }
    | { status: "frozen"; leaseId: string; sessionId: string }
    | NativePluginPageInstanceFailure {
    if (input.sessionId === undefined) return { status: "none" };
    const sessionId = input.sessionId.trim();
    if (input.slot !== "session.row" || !isBoundedText(sessionId, MAX_SESSION_ID_CHARS)) {
      return failure("plugin_page_instance_invalid");
    }
    const lease = this.runtime.authority.readLease({
      kind: "session",
      sessionId,
      workspaceKey: owner.workspaceKey,
    });
    // 没有租约就没有可证明的 owner：不降级成能写别的会话的实例。
    return lease
      ? { status: "frozen", leaseId: lease.leaseId, sessionId }
      : failure("plugin_page_instance_detached");
  }

  /** 冻结的绑定是否仍然成立：撤权、重装、附件换代或作用域租约轮换都会让它失败。 */
  private isLive(instance: PageInstance): boolean {
    if (instance.closed) return false;
    // 冻结的会话目标按打开时的 owner 租约判活：会话换代后旧实例既不能写，也不再被复用。
    const frozenLeaseId = frozenSessionLeaseId(instance);
    const frozenId = frozenSessionId(instance);
    if (frozenLeaseId !== undefined && frozenId !== undefined &&
        this.runtime.authority.readLease({ kind: "session", sessionId: frozenId, workspaceKey: instance.workspaceKey })?.leaseId !== frozenLeaseId) {
      return false;
    }
    try {
      this.runtime.authority.verifyBinding(instance.binding);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * 开启设置租约：一个页面实例最多一份。页面必须仍然存活，贡献在**同一装配代次**里
   * 同时声明 `app.settings.read` 与 `app.settings.changed`，读取绑定还要与展示绑定
   * 同附件、同安装代次、同作用域租约。任一条不成立都不签发。
   */
  private subscribeSettings(instance: PageInstance): NativePluginPageSettingsOutcome {
    const existing = instance.settings;
    // 已经开启过：关闭/撤权/释放后不再复活，重连必须按页面生命周期重开实例。
    if (existing) {
      if (existing.closed) return unavailable;
      if (this.verifySettings(instance, existing)) return subscribed;
      this.closeSettings(instance);
      return unavailable;
    }
    if (!this.isLive(instance)) {
      this.teardown(instance);
      return unavailable;
    }
    if (!this.declaresSettingsEvents(instance)) return unavailable;

    let binding: NativePluginBinding;
    try {
      // 不给 `contributionId`：目标绑定按插件 + 工作区作用域签发（与票据 verify 同口径）。
      // 「声明在这条贡献上」已由上面的清单快照逐项复核，这里只回答逐目标是否仍然授予。
      binding = this.runtime.issueBinding({
        attachmentId: instance.attachmentId,
        pluginId: instance.pluginId,
        scope: { kind: "app" },
        target: APP_SETTINGS_READ_TARGET,
      });
    } catch {
      return unavailable;
    }
    // 装配在本次命令中换代时，读取绑定与展示绑定不再是同一代：不交付混代租约。
    if (!sameInstanceGeneration(instance.binding, binding)) {
      this.runtime.authority.releaseBinding(binding.bindingId);
      return unavailable;
    }
    const lease: PageSettingsLease = {
      binding,
      closed: false,
      queue: createPluginHostPreferencesDelivery({
        canDeliver: () => this.verifySettings(instance, lease),
        send: (sequence, payload) => {
          lease.response = { status: "delivery", sequence, payload };
          return true;
        },
      }),
    };
    instance.settings = lease;
    if ("section" in instance && instance.section.hasRunner) {
      this.bindSectionRunner(instance);
    }
    return subscribed;
  }

  private bindSectionRunner(instance: Extract<PageInstance, { section: SectionCandidate }>) {
    if (!instance.section.hasRunner || instance.sectionRunnerBlocked) return undefined;
    if (instance.sectionRunner) {
      return instance.sectionRunner.runner.closed ? undefined : instance.sectionRunner;
    }
    // 读取绑定不能启动代码。执行授权与已打开实例、读取绑定必须属于同一份附件和安装代次。
    let execution: NativePluginBinding;
    const workspaceScoped = instance.binding.scope.kind === "workspace";
    try {
      execution = this.issueSectionBinding(instance, workspaceScoped
        ? PLUGIN_UI_WORKSPACE_SECTION_RUN_CAPABILITY : PLUGIN_UI_SETTINGS_SECTION_RUN_CAPABILITY);
    } catch {
      return undefined;
    }
    const bindings = [execution];
    // 本槽位可用的读取授权：项目行有两条（整份快照 + 显式分页），其余槽位一项。
    const slotReadCapabilities = workspaceSectionReadCapabilities(instance.section.slot);
    const sectionReaders = slotReadCapabilities.flatMap((capability) => {
      const read = this.resolveSectionReader(capability);
      return read ? [{ capability, read: (raw: unknown, signal: AbortSignal) => read(instance.workspace, raw, signal) }] : [];
    });
    // 变更事件与读取授权精确配对：槽位决定事件，也只有本槽位的那一条读取授权能接它。
    const change = instance.section.workspaceChanges;
    const readCapabilities = workspaceScoped
      ? (slotReadCapabilities.length > 0
          ? [...slotReadCapabilities]
          : instance.section.slot === "workspace.files.actions"
            ? [PLUGIN_UI_WORKSPACE_FILES_READ_CAPABILITY]
            : instance.section.slot === "workspace.git.actions"
              ? [PLUGIN_GIT_READ_CAPABILITY]
              : [])
      : [APP_PAGE_SETTINGS_READ_CAPABILITY_ID, PLUGIN_UI_APP_MODELS_READ_CAPABILITY];
    for (const capability of readCapabilities) {
      try {
        bindings.push(this.issueSectionBinding(instance, capability));
      } catch {
        // 未声明或未授权的读取能力不进入当前 runner。
      }
    }
    // 插件私有存储（4.1）：只对工作区作用域签发，读写两条授权互不隐含。
    // 未声明或未授权的能力不进入 runner，也就不会被帧选用。
    for (const capability of workspaceScoped
      ? [PLUGIN_UI_PLUGIN_SETTINGS_READ_CAPABILITY, PLUGIN_UI_PLUGIN_SETTINGS_WRITE_CAPABILITY]
      : []) {
      try {
        bindings.push(this.issueSectionBinding(instance, capability));
      } catch {
        // 没有该授权：私有存储保持不可用。
      }
    }
    const readFiles = this.readWorkspaceFiles;
    const filesReader = instance.section.slot === "workspace.files.actions" && readFiles
      ? createSectionWorkspaceFilesReader((raw, signal) => readFiles(instance.workspace, raw, signal))
      : undefined;
    const changes = this.workspaceChanges;
    const changeBinding = change && bindings.find(({ target }) =>
      target.family === "capability" && target.id === change.readCapability);
    const runner = createNativePluginSettingsRunner({
      create: () => createNativePluginRuntimeUiRunner({
        bindings,
        contributionId: instance.contributionId,
        owner: this.runtime,
        capabilitySupported: this.capabilitySupported,
        ...(this.readHostPreferences ? { readHostPreferences: this.readHostPreferences } : {}),
        ...(filesReader ? { readWorkspaceFiles: filesReader } : {}),
        ...(sectionReaders.length > 0 ? { workspaceSectionReads: sectionReaders } : {}),
        ...(workspaceScoped ? {
          pluginPrivateStorage: {
            workspacePath: instance.workspace.workspacePath,
            ...(instance.workspace.workspaceIdentity
              ? { workspaceIdentity: instance.workspace.workspaceIdentity }
              : {}),
          },
        } : {}),
        ...(workspaceScoped && this.readWorkspaceGit ? {
          readWorkspaceGit: (binding, raw, signal) => {
            const { request } = parsePluginGitReadRequest(raw);
            if (!request || binding.scope.workspaceKey !== instance.workspaceKey) throw new Error("Git read unavailable");
            return this.readWorkspaceGit!(instance.workspace, request, signal);
          },
        } : {}),
      }),
      ...(change && changeBinding && changes ? {
        watchWorkspaceChanges: async (watch) => {
          // 事件 + 读取授权一起交给 runner：租约创建时就固定事件，后续 offer 只能走这一条。
          const lease = await watch(change.readCapability, change.event);
          // 等待期间 runner 可能已经被关闭或回收：已关闭的子租约不再建立接收端。
          if (!lease) return undefined;
          if (lease.closed || !this.isLive(instance) || instance.sectionRunnerBlocked) {
            lease.release();
            return undefined;
          }
          const release = changes.retain(instance.workspace, change.event, (revision) => {
            if (lease.closed) return false;
            return lease.offer({ revision });
          }, {
            // 每次 idle/changed 之后复核附件与子进程租约：失效即摘掉接收端，不猜下一代。
            isCurrent: () => this.isLive(instance) && !lease.closed,
            // 观察结束（传输失败或订阅结束）时同时释放 runner 一侧，两侧都不再假装还订阅着。
            onClosed: () => lease.release(),
          });
          return () => { release(); lease.release(); };
        },
      } : {}),
      watchSettings: instance.section.settingsEvents && bindings.some((binding) =>
        binding.target.family === "capability" && binding.target.id === APP_PAGE_SETTINGS_READ_CAPABILITY_ID),
      onClose: (closing) => {
        this.trackRunnerClose(closing);
        for (const binding of bindings) this.runtime.authority.releaseBinding(binding.bindingId);
        // 装配失败后等旧 runner 清理完毕，再允许下一次显式操作重新装配。
        void closing.then(() => {
          if (instance.sectionRunner?.runner === runner) delete instance.sectionRunner;
        });
      },
    });
    instance.sectionRunner = { runner, bindings };
    return instance.sectionRunner;
  }

  /**
   * 投递一份已提交快照。修订号只前进：重复或迟到的旧快照不占用槽位，也不覆盖更新的待发帧。
   * 在途期间只保留最新一份，因此同一时刻最多一帧可被 ACK，队列不会被重复快照填满。
   */
  private offerSettings(
    instance: PageInstance,
    event: PluginHostPreferencesEvent,
  ): NativePluginPageSettingsOutcome {
    return this.dispatchSettings(instance, (queue) => {
      queue.offer(event);
      instance.sectionRunner?.runner.offer(event);
    });
  }

  /**
   * 确认在途帧。只接受当前在途序号：错序、迟到与别的实例的 ACK 既不释放槽位，也不改变租约
   * 状态。刷新排队帧前再复核一次两份绑定，因为这一步才真正决定披露。
   */
  private ackSettings(instance: PageInstance, sequence: number): NativePluginPageSettingsOutcome {
    return this.dispatchSettings(instance, (queue) => queue.ack(sequence));
  }

  private dispatchSettings(
    instance: PageInstance,
    dispatch: (queue: PageSettingsLease["queue"]) => void,
  ): NativePluginPageSettingsOutcome {
    const lease = instance.settings;
    if (!lease || lease.closed) return unavailable;
    if (!this.verifySettings(instance, lease)) {
      this.closeSettings(instance);
      return unavailable;
    }
    dispatch(lease.queue);
    if (lease.queue.closed) {
      this.closeSettings(instance);
      return unavailable;
    }
    const response = lease.response;
    lease.response = undefined;
    return response ?? idle;
  }

  /** 释放是幂等的：没有租约或已经关闭都只需回 `idle`，实例仍可按展示语义使用。 */
  private releaseSettings(instance: PageInstance): NativePluginPageSettingsOutcome {
    this.closeSettings(instance);
    return idle;
  }

  /**
   * 同步复核两份绑定：展示与读取都必须是当前授权，且仍属于当前附件与作用域租约。
   * 任一失败即视为撤权/换代/断链，调用方必须终止租约而不是继续交付。
   */
  private verifySettings(instance: PageInstance, lease: PageSettingsLease): boolean {
    try {
      this.runtime.authority.verifyBinding(instance.binding);
      this.runtime.authority.verifyBinding(lease.binding);
      return true;
    } catch {
      return false;
    }
  }

  /** 终止设置租约：归还读取绑定、丢掉在途与待发帧，并留下不可复用的墓碑。 */
  private closeSettings(instance: PageInstance): void {
    const lease = instance.settings;
    if (!lease || lease.closed) return;
    lease.closed = true;
    lease.queue.close();
    lease.response = undefined;
    this.closeSectionRunner(instance);
    this.runtime.authority.releaseBinding(lease.binding.bindingId);
  }

  private closeSectionRunner(instance: PageInstance) {
    instance.sectionRunnerBlocked = true;
    void instance.sectionRunner?.runner.close();
  }

  /**
   * 贡献声明检查：同一装配代次里的实例贡献必须显式声明读取能力与变更事件。
   * 只读公开装配快照，不新建能力目录，也不改变可打开页面集合。
   */
  private declaresSettingsEvents(instance: PageInstance): boolean {
    const generation = this.runtime
      .listAssembledContributions(instance.workspaceKey)
      .find((entry) => entry.pluginId === instance.pluginId);
    if (!generation || generation.viewId !== instance.binding.viewId) return false;
    const found = generation.contributions.find((entry) => entry.id === instance.contributionId);
    if (!found || !isPluginUiContribution(found)) return false;
    return (
      found.scope === "app" &&
      found.capabilities.includes(APP_PAGE_SETTINGS_READ_CAPABILITY_ID) &&
      found.subscriptions.includes(APP_PAGE_SETTINGS_CHANGED_EVENT_ID)
    );
  }

  private declaresPageCapability(
    instance: Extract<PageInstance, { token: string }>,
    capabilityId: string,
  ): boolean {
    const generation = this.runtime
      .listAssembledContributions(instance.workspaceKey)
      .find((entry) => entry.pluginId === instance.pluginId);
    if (!generation || generation.viewId !== instance.binding.viewId) return false;
    const found = generation.contributions.find((entry) => entry.id === instance.contributionId);
    return !!found && isPluginUiContribution(found) && found.capabilities.includes(capabilityId);
  }

  /** 独立页的工作区级意图只根据当前声明、目录与独立授予投影。 */
  private canUseWorkspaceFileIntent(
    instance: Extract<PageInstance, { token: string }>,
    capabilityId: typeof PLUGIN_UI_PLATFORM_SELECT_FILE_CAPABILITY | typeof PLUGIN_UI_PLATFORM_OPEN_WORKSPACE_FILE_CAPABILITY,
  ): boolean {
    if (!this.capabilitySupported(capabilityId) || !this.declaresPageCapability(instance, capabilityId)) return false;
    let binding: NativePluginBinding | undefined;
    try {
      // 不给 `contributionId`：目标绑定按插件 + 工作区作用域签发（与票据 verify 同口径）。
      // 「声明在这条贡献上」已由上面的清单快照逐项复核，这里只回答逐目标是否仍然授予。
      binding = this.runtime.issueBinding({
        attachmentId: instance.attachmentId,
        pluginId: instance.pluginId,
        scope: { kind: "workspace", workspaceKey: instance.workspaceKey },
        target: {
          family: "capability",
          id: capabilityId,
          version: PLUGIN_UI_CONTRACT_VERSION,
        },
      });
      if (binding.viewId !== instance.binding.viewId) return false;
      this.runtime.authority.verifyBinding(binding);
      return true;
    } catch {
      return false;
    } finally {
      if (binding) this.runtime.authority.releaseBinding(binding.bindingId);
    }
  }

  /** 摘除实例 → 归还设置租约与展示绑定。摘除是同步的，之后的令牌请求立刻按未知实例拒绝。 */
  /**
   * `open` 回执的 copy-text 投影（task 4.6）：与 select-file 同一套闸门，但授权是 `app` 作用域。
   *
   * 复制写入落在客户端设备，与目标工作区无关，所以目标绑定按 `app` 作用域签发、复核后立即归还；
   * 目录仍 `supported: false` 时恒不投影，只有隔离的本地验收构建（`capabilitySupported` 注入）才能看到
   * `["copy-text"]`。客户端拿到投影后还要在显示确认条前自己做一次活体复核，投影不是常设授权。
   */
  private copyTextIntents(
    instance: Extract<PageInstance, { token: string }>,
  ): Array<"copy-text"> {
    if (!this.capabilitySupported(PLUGIN_UI_PLATFORM_COPY_TEXT_CAPABILITY)) return [];
    const generation = this.runtime
      .listAssembledContributions(instance.workspaceKey)
      .find((entry) => entry.pluginId === instance.pluginId);
    if (!generation || generation.viewId !== instance.binding.viewId) return [];
    const found = generation.contributions.find((entry) => entry.id === instance.contributionId);
    if (!found || !isPluginUiContribution(found)) return [];
    if (!found.capabilities.includes(PLUGIN_UI_PLATFORM_COPY_TEXT_CAPABILITY)) return [];
    let binding: NativePluginBinding | undefined;
    try {
      // 不给 `contributionId`：目标绑定按插件 + `app` 作用域签发。「声明在这条贡献上」已由上面的
      // 清单快照逐项复核，这里只回答逐目标是否仍然授予。
      binding = this.runtime.issueBinding({
        attachmentId: instance.attachmentId,
        pluginId: instance.pluginId,
        scope: { kind: "app" },
        target: {
          family: "capability",
          id: PLUGIN_UI_PLATFORM_COPY_TEXT_CAPABILITY,
          version: PLUGIN_UI_CONTRACT_VERSION,
        },
      });
      if (binding.viewId !== instance.binding.viewId) return [];
      this.runtime.authority.verifyBinding(binding);
      return ["copy-text"];
    } catch {
      return [];
    } finally {
      if (binding) this.runtime.authority.releaseBinding(binding.bindingId);
    }
  }

  private teardown(instance: PageInstance): void {
    if (instance.closed) return;
    instance.closed = true;
    // 在途直接写帧立即取消：摘除之后的回执不再交付，也不补发第二帧。
    this.abortSectionWrite(instance);
    this.instances.delete(instance.instanceId);
    this.closeSettings(instance);
    this.closeSectionRunner(instance);
    this.runtime.authority.releaseBinding(instance.binding.bindingId);
  }
}

/**
 * 一个贡献是否可作为独立页面打开：`app.page`、`app` 作用域、自己声明了展示授权，
 * 且宿主按槽位协商选中的就是它的页面渲染器。`resolveSurfaceEntry` 是资源范围的唯一判定，
 * 这里再与选中的 `page.entry` 交叉核对，避免把别的声明当成入口。
 */
function resolvePageCandidate(contribution: PluginContribution, targetSlot: typeof APP_PAGE_SLOT | typeof SETTINGS_PAGE_SLOT): Omit<
  PageCandidate,
  "pluginId" | "viewId"
> | undefined {
  if (!isPluginUiContribution(contribution)) return undefined;
  if (contribution.slot !== targetSlot || contribution.scope !== "app") return undefined;
  if (targetSlot === SETTINGS_PAGE_SLOT && contribution.primary?.renderer !== "page") return undefined;
  if (!contribution.capabilities.includes(APP_PAGE_DISPLAY_CAPABILITY_ID)) return undefined;
  const slot = getPluginUiSlot(targetSlot);
  if (!slot) return undefined;
  const resolution = resolvePluginUiContribution({
    contribution,
    host: { kindVersion: PLUGIN_UI_KIND_VERSION, renderers: slot.renderers },
  });
  if (resolution.status === "unsupported" || resolution.declaration.renderer !== "page" ||
      (targetSlot === SETTINGS_PAGE_SLOT && resolution.status !== "ready")) {
    return undefined;
  }
  const entry = resolveSurfaceEntry([contribution], contribution.id);
  if (entry === undefined || entry !== resolution.declaration.page.entry) return undefined;
  return {
    contributionId: contribution.id,
    entry,
    title: contribution.title ?? contribution.id,
  };
}

/**
 * 私有写帧的唯一成功终态。`failed` / `unavailable` 与未知形状都不算完成：插件必须重读列表
 * 才能知道这一行的真实状态。
 */
function isCompletedTodoWrite(outcome: unknown): boolean {
  return typeof outcome === "object" && outcome !== null &&
    (outcome as { status?: unknown }).status === "completed";
}

/**
 * 会话行私有写帧回执 → 区块结算。
 *
 * - 领域确认的 `ok`/`stale` 才算跑过，并带上有界回执；
 * - 删除已归档的 `deleted` 同样是领域确认（回执不带会话元数据）；
 * - 目标已退出归档时是 `conflict`：受归档 guard 保护的空操作（会话与历史都保留），按 `error` +
 *   `receipt.status: "stale"` 结算，请列表所有者重读一次，不重发帧；
 * - 帧在领域之前拒绝时按 `rejected` 结算（不能当领域失败重试）；
 * - 领域拒绝/失败按 `error`；
 * - 已派发但终态不明（`unknown`、写后失效、帧回执越界）按 `error` + `receipt.status: "unknown"`：
 *   既不当成功，也不谎称「没跑」，且不自动重试。
 */
function settleSectionSessionWrite(outcome: unknown): {
  outcome: "ok" | "rejected" | "error";
  receipt?: NativePluginPageSectionReceipt;
} {
  if (!isRecord(outcome)) return { outcome: "error", receipt: { status: "unknown" } };
  const status = outcome.status;
  if (status === "ok" || status === "stale" || status === "deleted") {
    return { outcome: "ok", receipt: { status: status === "deleted" ? "ok" : status } };
  }
  if (status === "conflict") return { outcome: "error", receipt: { status: "stale" } };
  if (status === "rejected") return { outcome: "rejected" };
  if (status === "unavailable") return { outcome: "rejected" };
  if (status === "failed") return { outcome: "error" };
  // unknown 与未知形状：请求已经发出去，只能报告终态未确认。
  return { outcome: "error", receipt: { status: "unknown" } };
}

/** 确定性顺序：与装配/清单遍历顺序无关，目录上限才有稳定含义。 */
function collectCandidates(
  assembled: readonly AssembledGeneration[],
  slot: typeof APP_PAGE_SLOT | typeof SETTINGS_PAGE_SLOT = APP_PAGE_SLOT,
): PageCandidate[] {
  const candidates: PageCandidate[] = [];
  for (const generation of assembled) {
    for (const contribution of generation.contributions) {
      const resolved = resolvePageCandidate(contribution, slot);
      if (!resolved) continue;
      candidates.push({ ...resolved, pluginId: generation.pluginId, viewId: generation.viewId });
    }
  }
  return candidates.toSorted(
    (left, right) =>
      left.pluginId.localeCompare(right.pluginId) ||
      left.contributionId.localeCompare(right.contributionId),
  );
}

function collectNavigation(
  assembled: readonly AssembledGeneration[],
  pages: readonly PageCandidate[],
): ZCodeNativePluginPageNavigationEntry[] {
  const entries: ZCodeNativePluginPageNavigationEntry[] = [];
  for (const { pluginId, viewId, contributions } of assembled) {
    for (const contribution of contributions) {
      if (entries.length >= NATIVE_PLUGIN_PAGE_MAX_NAVIGATION_ENTRIES) return entries;
      if (!isPluginUiContribution(contribution)) continue;
      const { id, slot, scope, pageContributionId } = contribution;
      const validScope =
        (slot === "app.navigation" && scope === "app") ||
        (slot === "workspace.navigation" && scope === "workspace");
      if (
        !pageContributionId ||
        !validScope ||
        contribution.version !== PLUGIN_UI_KIND_VERSION ||
        contribution.primary?.renderer !== "native"
      ) continue;
      // 同名页面不能跨插件或代次匹配；只有这次已授权且列出的页面可作为目标。
      if (!pages.some((page) =>
        page.pluginId === pluginId && page.viewId === viewId &&
        page.contributionId === pageContributionId
      )) continue;
      entries.push({
        slot,
        pluginId,
        contributionId: id,
        pageContributionId,
        title: contribution.title ?? id,
      });
    }
  }
  return entries;
}

/**
 * 临时绑定：签发、复核、在 `finally` 里归还。`viewId` 必须与读取声明时那一代副本一致，
 * 避免装配在本次请求中途换代后给出混代目录。
 */
function withTemporaryBinding<T>(
  runtime: NativePluginRuntimeAuthority,
  owner: PageOwner,
  candidate: PageCandidate | SectionCandidate,
  produce: () => T,
): T {
  const binding = runtime.issueBinding({
    attachmentId: owner.attachmentId,
    contributionId: candidate.contributionId,
    pluginId: candidate.pluginId,
    scope: displayScope(owner, candidate),
    target: displayTarget(candidate),
  });
  try {
    if (binding.viewId !== candidate.viewId) {
      throw Object.assign(new Error("Plugin page install generation changed"), {
        code: "plugin_authority_stale_install",
      });
    }
    runtime.authority.authorize(binding);
    const result = produce();
    runtime.authority.authorize(binding);
    return result;
  } finally {
    runtime.authority.releaseBinding(binding.bindingId);
  }
}

function displayTarget(candidate: PageCandidate | SectionCandidate): NativePluginGrantTarget {
  if ("entry" in candidate) return APP_PAGE_DISPLAY_TARGET;
  return candidate.slot === SETTINGS_SECTION_SLOT ? SETTINGS_SECTION_DISPLAY_TARGET : {
    family: "capability", id: PLUGIN_UI_WORKSPACE_SECTION_VIEW_CAPABILITY, version: PLUGIN_UI_CONTRACT_VERSION,
  };
}

function displayScope(owner: PageOwner, candidate: PageCandidate | SectionCandidate): NativePluginBinding["scope"] {
  return "slot" in candidate && candidate.slot !== SETTINGS_SECTION_SLOT
    ? { kind: "workspace", workspaceKey: owner.workspaceKey }
    : { kind: "app" };
}

function pageHandle(
  instance: Extract<PageInstance, { token: string }>,
  scopedPlatformIntents: NonNullable<NativePluginPageHandle["scopedPlatformIntents"]>,
): Extract<NativePluginPageOpenOutcome, { status: "opened" }> {
  return {
    instance: {
      contributionId: instance.contributionId,
      entry: instance.entry,
      generation: instance.binding.generation,
      instanceId: instance.instanceId,
      pluginId: instance.pluginId,
      ...(scopedPlatformIntents.length === 0 ? {} : { scopedPlatformIntents }),
      token: instance.token,
    },
    status: "opened",
  };
}

function failure(code: NativePluginPageInstanceErrorCode): NativePluginPageInstanceFailure {
  return { code, message: ERROR_MESSAGES[code], status: "error" };
}

const subscribed = { status: "subscribed" } as const;
const idle = { status: "idle" } as const;
const unavailable = { status: "unavailable" } as const;

/**
 * 设置命令的运行时形状检查：Host 与插件都写不了身份，但注册表也不假设调用方一定传了
 * 共享 schema 校验过的载荷，非法值一律按「不可用」处理。
 */
function isSettingsCommand(command: NativePluginPageSettingsCommand): boolean {
  if (!isRecord(command)) return false;
  if (!isBoundedText(command.instanceId, MAX_INSTANCE_ID_CHARS)) return false;
  switch (command.action) {
    case "subscribe":
    case "release":
      return true;
    case "ack":
      return Number.isSafeInteger(command.sequence) && command.sequence > 0;
    case "offer": {
      const event = command.event as { revision?: unknown } | undefined;
      return (
        typeof event === "object" &&
        event !== null &&
        typeof event.revision === "number" &&
        Number.isSafeInteger(event.revision) &&
        event.revision >= 0
      );
    }
    default:
      return false;
  }
}

/** 该实例在打开时冻结的选中会话；非 `session.row` 实例没有这个目标。 */
function frozenSessionId(instance: PageInstance): string | undefined {
  return "section" in instance ? instance.sessionRow?.sessionId : undefined;
}

/** 该实例在打开时冻结的选中项目成员；只用于实例复用键，不对外交付。 */
function frozenMemberId(instance: PageInstance): string | undefined {
  return "section" in instance ? instance.projectMenu?.memberId : undefined;
}

/**
 * `project.menu` 的选中成员冻结：只有这一种打开可以带它，空白与超长值直接拒绝。
 * CLI 没有目录，所以这里不核对存在性、不解析地址，也不读写文件系统。
 */
function freezeProjectMember(
  input: NativePluginPageOpenInput,
):
  | { status: "none" }
  | { status: "frozen"; memberId: string }
  | NativePluginPageInstanceFailure {
  if (input.memberId === undefined) return { status: "none" };
  const memberId = input.memberId.trim();
  if (input.slot !== "project.menu" || !isBoundedText(memberId, MAX_MEMBER_ID_CHARS)) {
    return failure("plugin_page_instance_invalid");
  }
  return { status: "frozen", memberId };
}

/**
 * `plugins.detail` 的已安装插件目标：只有该槽位接受，且必须是有界非空文本。
 * 返回 `undefined` 表示该请求没有目标且不属于该槽位，`null` 表示请求本身无效。
 */
function installedDetailTarget(input: {
  installedPluginId?: string | undefined;
  slot?: string | undefined;
}): string | undefined | null {
  if (input.installedPluginId === undefined) {
    return input.slot === "plugins.detail" ? null : undefined;
  }
  if (input.slot !== "plugins.detail") return null;
  const target = input.installedPluginId.trim();
  return isBoundedText(target, MAX_PLUGIN_ID_CHARS) ? target : null;
}

/** 冻结目标时仍活动的 owner 租约：租约换代后旧实例不再可写，也不再被复用。 */
function frozenSessionLeaseId(instance: PageInstance): string | undefined {
  return "section" in instance ? instance.sessionRow?.leaseId : undefined;
}

/**
 * 实例与命令的归属逐项一致：仍在注册表里、未关闭、连接附件按对象身份相同、
 * 连接代次与工作区 key 都相同。重连、配对重放与换代都会换新附件对象，旧命令一律不通过。
 */
function isAttachedInstance(
  instance: PageInstance | undefined,
  owner: PageOwner,
  instances: ReadonlyMap<string, PageInstance>,
): instance is PageInstance {
  return (
    instance !== undefined &&
    !instance.closed &&
    instances.get(instance.instanceId) === instance &&
    instance.attachment === owner.attachment &&
    instance.attachmentId === owner.attachmentId &&
    instance.connectionGeneration === owner.connectionGeneration &&
    instance.workspaceKey === owner.workspaceKey &&
    instance.workspace.workspacePath === owner.workspace.workspacePath
  );
}

/**
 * 读取绑定与展示绑定必须来自同一附件代次、同一安装代次与同一作用域租约。
 * 比较的是签发时冻结的值：装配换代后两边都会复核失败，这里提前拒绝混代组合。
 */
function sameInstanceGeneration(
  display: NativePluginBinding,
  read: NativePluginBinding,
): boolean {
  return (
    sameInstanceAssembly(display, read) &&
    read.scope.kind === display.scope.kind &&
    read.lease.leaseId === display.lease.leaseId
  );
}

/**
 * 展示绑定与写绑定同属一个实例：同附件、同插件/视图、同安装代次与同一工作区。
 * 会话作用域写绑定自带会话租约，因此租约由各自的 `verifyBinding` 复核，这里不比较 leaseId。
 */
function sameInstanceAssembly(display: NativePluginBinding, write: NativePluginBinding): boolean {
  return (
    write.pluginId === display.pluginId &&
    write.viewId === display.viewId &&
    write.installIdentity === display.installIdentity &&
    write.installDigest === display.installDigest &&
    write.assemblyId === display.assemblyId &&
    write.attachment === display.attachment &&
    write.scope.workspaceKey === display.scope.workspaceKey
  );
}

/**
 * 授权/运行时错误 → 公开页面码。与 `native-plugin-panel-runner.ts` 的
 * `panelErrorCode` 是同一份权威口径，只是这里的回执词汇针对页面实例。
 */
function instanceErrorCode(error: unknown): NativePluginPageInstanceErrorCode {
  const failure = error as { code?: unknown; denial?: unknown } | undefined;
  switch (failure?.code) {
    case "plugin_authority_revoked":
      switch (failure.denial) {
        case "not_granted":
          return "plugin_page_instance_not_granted";
        case "stale_install":
          return "plugin_page_instance_stale";
        case "untrusted_source":
        case "unsupported":
          return "plugin_page_instance_unsupported";
        default:
          return "plugin_page_instance_not_granted";
      }
    case "plugin_authority_target":
    case "plugin_authority_scope":
    case "plugin_runtime_surface_unknown":
      return "plugin_page_instance_unsupported";
    case "plugin_authority_lease":
    case "plugin_authority_binding":
    case "plugin_authority_attachment":
      return "plugin_page_instance_detached";
    case "plugin_authority_stale_install":
      return "plugin_page_instance_stale";
    case "plugin_authority_unavailable":
    case "plugin_runtime_unavailable":
      return "plugin_page_instance_unavailable";
    default:
      return "plugin_page_instance_unavailable";
  }
}

/** 32 字节 CSPRNG → base64url；没有安全随机源时直接抛错，不回退 `Math.random`。 */
function createInstanceToken(): string {
  return randomBytes(INSTANCE_TOKEN_BYTES).toString("base64url");
}

/** 定长比较：先比长度再比内容，避免按字节提前返回泄露令牌前缀。 */
function sameToken(expected: string, received: string): boolean {
  const left = Buffer.from(expected, "utf8");
  const right = Buffer.from(received, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

function isAbortError(error: unknown): boolean {
  return (error as { name?: unknown } | undefined)?.name === "AbortError";
}

function boundLimit(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isSafeInteger(value) || value < 1) return fallback;
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

function isBoundedText(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= max;
}

function isBoundedString(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length <= max;
}

function parseWorkspace(raw: unknown): NativePluginPageWorkspace | undefined {
  if (!isRecord(raw) || !hasOnlyKeys(raw, WORKSPACE_KEYS)) return undefined;
  if (!isBoundedText(raw.workspacePath, MAX_WORKSPACE_CHARS)) return undefined;
  if (raw.workspaceIdentity !== undefined && !isBoundedString(raw.workspaceIdentity, MAX_WORKSPACE_CHARS)) {
    return undefined;
  }
  if (raw.remoteSessionId !== undefined && !isBoundedString(raw.remoteSessionId, MAX_WORKSPACE_CHARS)) {
    return undefined;
  }
  return {
    workspacePath: raw.workspacePath,
    ...(raw.workspaceIdentity === undefined ? {} : { workspaceIdentity: raw.workspaceIdentity }),
    ...(raw.remoteSessionId === undefined ? {} : { remoteSessionId: raw.remoteSessionId }),
  };
}

function parseClientInput(
  raw: unknown,
  allowed: readonly string[],
): NativePluginPageClientInput | undefined {
  if (!isRecord(raw) || !hasOnlyKeys(raw, allowed)) return undefined;
  if (!isBoundedText(raw.connectionAttachmentId, MAX_ATTACHMENT_ID_CHARS)) return undefined;
  const generation = raw.connectionGeneration;
  if (typeof generation !== "number" || !Number.isSafeInteger(generation) || generation < 1) {
    return undefined;
  }
  const workspace = parseWorkspace(raw.workspace);
  if (!workspace) return undefined;
  return { connectionAttachmentId: raw.connectionAttachmentId, connectionGeneration: generation, workspace };
}

function parseOpenInput(raw: unknown): NativePluginPageOpenInput | undefined {
  const input = parseClientInput(raw, OPEN_KEYS);
  if (!input || !isRecord(raw)) return undefined;
  if (!isBoundedText(raw.pluginId, MAX_PLUGIN_ID_CHARS)) return undefined;
  if (!isBoundedText(raw.contributionId, MAX_CONTRIBUTION_ID_CHARS)) return undefined;
  return { ...input, contributionId: raw.contributionId, pluginId: raw.pluginId };
}

function parseCloseInput(raw: unknown): NativePluginPageCloseInput | undefined {
  const input = parseClientInput(raw, CLOSE_KEYS);
  if (!input || !isRecord(raw)) return undefined;
  if (!isBoundedText(raw.instanceId, MAX_INSTANCE_ID_CHARS)) return undefined;
  return { ...input, instanceId: raw.instanceId };
}

function parseReadInput(raw: unknown): NativePluginPageReadInput | undefined {
  if (!isRecord(raw) || !hasOnlyKeys(raw, READ_KEYS)) return undefined;
  if (!isBoundedText(raw.instanceId, MAX_INSTANCE_ID_CHARS)) return undefined;
  if (typeof raw.token !== "string" || !INSTANCE_TOKEN_PATTERN.test(raw.token)) return undefined;
  if (!isBoundedText(raw.relativePath, MAX_RELATIVE_PATH_CHARS)) return undefined;
  const maxBytes = raw.maxBytes;
  if (maxBytes !== undefined && (typeof maxBytes !== "number" || !Number.isSafeInteger(maxBytes) || maxBytes < 1)) {
    return undefined;
  }
  const signal = raw.signal;
  if (
    signal !== undefined &&
    (typeof signal !== "object" ||
      signal === null ||
      typeof (signal as { throwIfAborted?: unknown }).throwIfAborted !== "function")
  ) {
    return undefined;
  }
  return {
    instanceId: raw.instanceId,
    relativePath: raw.relativePath,
    token: raw.token,
    ...(maxBytes === undefined ? {} : { maxBytes }),
    ...(signal === undefined ? {} : { signal: signal as AbortSignal }),
  };
}
