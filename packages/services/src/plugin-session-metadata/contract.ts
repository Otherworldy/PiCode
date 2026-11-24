/**
 * plugin-session-metadata 模块公开契约：原生插件「会话列表与元数据动作」（OpenSpec task 3.2）。
 *
 * 三条边界：
 * - 动作 ID 面向产品语义，装配层再把它映射到能力目录里的授权 ID；本模块不发明新授权，
 *   也不读授权状态。读/写分类只用于宿主决定「要不要用户手势」与「能不能重试」。
 * - 目标由宿主解析：插件只提交会话 ID 与载荷，工作区路径/身份来自绑定。
 * - 输出是有界投影：不带本地路径、凭据、正文或 provider 私有字段。
 */
import type { ZCodeTaskMeta, ZCodeTaskMode } from "@picode/shared";
import type { ZCodeTaskListKind, ZCodeTaskListSortBy } from "#src/session/picodeTaskListTypes.js";
import type { IZCodeTaskService } from "#src/session/picodeTaskService.js";

export const PLUGIN_TASK_METADATA_ACTIONS = [
  "session.list",
  "session.create",
  "session.rename",
  "session.pin",
  "session.unread",
  "session.group",
  "session.archive",
  "session.deleteArchived",
] as const;

export type PluginTaskMetadataAction = (typeof PLUGIN_TASK_METADATA_ACTIONS)[number];

export const PLUGIN_TASK_METADATA_ACCESS = ["read", "write"] as const;
export type PluginTaskMetadataAccess = (typeof PLUGIN_TASK_METADATA_ACCESS)[number];

/** 列表分页上限；仓库列表查询没有 offset，超过 limit 的页要由客户端换查询条件。 */
export const PLUGIN_TASK_METADATA_DEFAULT_LIMIT = 50;
export const PLUGIN_TASK_METADATA_MAX_LIMIT = 100;
/** 单次分页最多扫描的行数：`offset + limit` 超过它必须收窄过滤条件，而不是无界翻页。 */
export const PLUGIN_TASK_METADATA_MAX_SCAN = 500;
export const PLUGIN_TASK_METADATA_MAX_SEARCH_LENGTH = 200;
export const PLUGIN_TASK_METADATA_MAX_TITLE_LENGTH = 200;
/** 回执记忆条数：只用于同一 bridge 存活期内的重复 commandId，不是持久幂等表。 */
export const PLUGIN_TASK_METADATA_MAX_REMEMBERED_COMMANDS = 64;

export interface PluginTaskMetadataActionDescriptor {
  action: PluginTaskMetadataAction;
  access: PluginTaskMetadataAccess;
  /** 作用域宽度：列表是 workspace 级，其余动作都指向单个会话。 */
  scope: "workspace" | "session";
  /** 是否要求宿主接纳一次真实用户手势（只对写动作成立）。 */
  gesture: boolean;
  /**
   * 同一 commandId 在重连后重发是否安全。
   * 只有归档删除成立：领域侧的归档 guard 与 tombstone 保证重复提交不会删历史。
   */
  retryable: boolean;
}

export type PluginTaskMetadataErrorCode =
  | "unknown-action"
  | "invalid-target"
  | "invalid-input"
  | "gesture-missing"
  | "task-state-conflict"
  | "plugin_capability_unsupported"
  | "task-service-failed";

export class PluginTaskMetadataError extends Error {
  constructor(
    readonly code: PluginTaskMetadataErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "PluginTaskMetadataError";
  }
}

/** 领域/校验错误 → 稳定回执码；非本模块错误统一按领域失败处理，不回放文案。 */
export function pluginTaskMetadataErrorCode(error: unknown): PluginTaskMetadataErrorCode {
  return error instanceof PluginTaskMetadataError ? error.code : "task-service-failed";
}

/** Host 已解析的目标：工作区来自绑定，会话只对单会话动作必填。 */
export interface PluginTaskMetadataTarget {
  workspacePath: string;
  workspaceIdentity?: string;
  sessionId?: string;
}

/** 交给 owner 端口复核的作用域；与 `NativePluginAuthority` 的 scope 同形。 */
export interface PluginTaskMetadataScope {
  kind: "workspace" | "session";
  workspaceKey?: string;
  sessionId?: string;
}

/** 一次动作调用：动作 ID、目标与载荷都来自宿主解析后的请求，不是插件自报的身份。 */
export interface PluginTaskMetadataCall {
  /** 同一次用户动作的重试沿用同一 commandId；本 bridge 只有进程内回执记忆。 */
  commandId: string;
  action: string;
  target: PluginTaskMetadataTarget;
  input?: unknown;
  /** 一次性用户手势接纳，由宿主 bridge 注入；写动作没有真实手势一律拒绝。 */
  consumeUserGesture?: () => boolean | Promise<boolean>;
}

/**
 * 会话元数据的有界投影；不含本地路径、标题生成中间态与 provider 私有字段。
 * `pinned` / `archived` 只在对应的写回执里出现：领域 meta 本身不携带 membership，
 * 列表成员关系由查询的 `kind` 决定。
 */
export interface PluginTaskMetadataSession {
  sessionId: string;
  title: string;
  titleRevision?: number;
  pinned?: boolean;
  archived?: boolean;
  unreadAt?: number;
  createdAt: number;
  updatedAt: number;
}

export interface PluginTaskMetadataPage {
  kind: ZCodeTaskListKind;
  items: PluginTaskMetadataSession[];
  total: number;
  /** 本次跳过的行数；不分页的读取恒为 0。 */
  offset: number;
  hasMore: boolean;
  /** 下一页的 offset；`hasMore` 为 false 时缺省。 */
  nextOffset?: number;
}

/** 归档删除逐项结果：`deleted` 与 `conflict` 都保留会话历史。 */
export interface PluginTaskMetadataDeletion {
  sessionId: string;
  outcome: "deleted" | "conflict" | "failed";
}

export const PLUGIN_TASK_METADATA_RESULT_STATUSES = [
  "ok",
  "conflict",
  "stale",
  "rejected",
  "failed",
] as const;
export type PluginTaskMetadataStatus = (typeof PLUGIN_TASK_METADATA_RESULT_STATUSES)[number];

/**
 * 一次动作的回执。`replayed` 只说明本 bridge 存活期内返回过同一 commandId 的结果；
 * Host 没有持久幂等表，因此不能据此承诺跨重启的重连重试。
 */
export interface PluginTaskMetadataResult {
  commandId: string;
  action: string;
  status: PluginTaskMetadataStatus;
  code?: PluginTaskMetadataErrorCode;
  retryable: boolean;
  replayed?: boolean;
  session?: PluginTaskMetadataSession;
  page?: PluginTaskMetadataPage;
  deletion?: PluginTaskMetadataDeletion;
}

/** 列表输入：kind 与 sortBy 直接落到现有列表查询，没有客户端排序。 */
export interface PluginTaskMetadataListInput {
  kind?: ZCodeTaskListKind;
  sortBy?: ZCodeTaskListSortBy;
  search?: string;
  limit?: number;
  /** 跳过的行数；`offset + limit` 不得超过 `PLUGIN_TASK_METADATA_MAX_SCAN`。 */
  offset?: number;
}

export interface PluginTaskMetadataRenameInput {
  title: string;
}

export interface PluginTaskMetadataPinInput {
  pinned: boolean;
}

export interface PluginTaskMetadataUnreadInput {
  unread: boolean;
  /** 已读的 compare-and-clear 版本；缺省沿用无条件写入语义。 */
  expectedUnreadAt?: number;
}

export interface PluginTaskMetadataArchiveInput {
  archived: boolean;
}

/**
 * 建会话只接受模式：标题来自首条用户输入（会话输入属于另一能力），
 * 不从元数据动作旁路写入。
 */
export interface PluginTaskMetadataCreateInput {
  mode?: ZCodeTaskMode;
}

/**
 * 领域服务窄面：只取列表读取与元数据单写入口，测试可直接伪造。
 *
 * `clearTaskUnreadIfMatches` 是已读 compare-and-clear 的唯一裁决：`cleared` 由领域 CAS 给出，
 * 不从返回的 `unreadAt` 反推（未命中与“已被别处清除”都是 `false`）。它与 `setTaskUnread` 共用
 * 同一个单写实现，不是第二条写入路径。
 */
export type PluginTaskMetadataTaskPort = Pick<
  IZCodeTaskService,
  | "createTask"
  | "renameTask"
  | "setTaskPinned"
  | "setTaskUnread"
  | "archiveTask"
  | "unarchiveTask"
  | "listTaskList"
  | "deleteArchivedTasks"
> & {
  clearTaskUnreadIfMatches(params: {
    taskId: string;
    workspacePath: string;
    workspaceIdentity?: string;
    expectedUnreadAt: number;
  }): Promise<{ meta: ZCodeTaskMeta; cleared: boolean }>;
};

/**
 * owner 端口：与 `NativePluginAuthority` 的读/写复核同形，宿主装配时可直接注入。
 * 复核失败的错误原样上抛（不在这里改成插件可读文案）。
 */
export interface PluginTaskMetadataOwnerPort<Binding> {
  authorize(binding: Binding, scope?: PluginTaskMetadataScope): unknown;
  commit<Prepared, Result>(
    binding: Binding,
    input: {
      scope?: PluginTaskMetadataScope;
      prepare: () => Promise<Prepared>;
      write: (prepared: Prepared) => Promise<Result> | Result;
    },
  ): Promise<Result>;
  deliver<T>(
    binding: Binding,
    input: { scope?: PluginTaskMetadataScope; produce: () => Promise<T> },
  ): Promise<T>;
}

/**
 * 任务索引 owner 的领域变更源（`workspace_task_list_changed`）。只交「有变化」信号：
 * 事件里的路径与 task meta 不转交插件，订阅者只能拿到重新授权读取后的有界页。
 */
export interface PluginTaskMetadataChangePort {
  subscribe(input: {
    workspacePath: string;
    workspaceIdentity?: string;
    onChange(): void;
  }): () => void;
}

export type PluginTaskMetadataListEvent =
  | { type: "page"; page: PluginTaskMetadataPage }
  /** 领域读取失败：订阅保留，下一次 owner 事件会重试。 */
  | { type: "failed"; code: PluginTaskMetadataErrorCode }
  /** 撤权、移除或连接换代：订阅已终止，不再读取或交付。 */
  | { type: "closed"; reason: unknown };

export interface PluginTaskMetadataSubscription {
  /** 建立订阅时读取的第一页（与后续事件同一授权、过滤与分页条件）。 */
  readonly initialPage: PluginTaskMetadataPage;
  /** 已终止（撤权/移除/连接失效或 dispose）；终止后不再交付。 */
  readonly closed: boolean;
  /** 退订；幂等。 */
  dispose(): void;
}

export interface PluginTaskMetadataBridgeOptions<Binding> {
  tasks: PluginTaskMetadataTaskPort;
  owner: PluginTaskMetadataOwnerPort<Binding>;
  /** 任务索引 owner 的变更源；缺省时订阅入口明确拒绝。 */
  changes?: PluginTaskMetadataChangePort;
  /** 回执记忆上限；默认 64，超出按最早记忆淘汰。 */
  maxRememberedCommands?: number;
}

export interface PluginTaskMetadataBridge<Binding> {
  /** 唯一入口：动作、作用域与载荷都在 call 里。 */
  run(binding: Binding, call: PluginTaskMetadataCall): Promise<PluginTaskMetadataResult>;
  /**
   * 订阅 `session.list` 的列表变化：每次 owner 事件后用同一授权与过滤条件重读，
   * 不推送增量。撤权/移除/连接失效时订阅自行终止。
   */
  subscribe(
    binding: Binding,
    call: PluginTaskMetadataCall,
    listener: (event: PluginTaskMetadataListEvent) => void,
  ): Promise<PluginTaskMetadataSubscription>;
}
