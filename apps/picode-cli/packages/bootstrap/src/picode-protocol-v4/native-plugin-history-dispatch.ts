// OpenSpec `add-native-plugin-platform` 3.3「Session history and search」的授权交付适配器。
//
// 只做一件事：把 Host 装配阶段签发的 `NativePluginBinding` 接到已有的历史读取 seam 上。
// - 身份只来自绑定：目标会话是 `scope.sessionId`，工作区是 `scope.workspaceKey`。载荷里没有
//   会话、路径、工作区、插件或附件 ID，多写一个字段就因 `strictObject` 校验失败。
// - 授权不在这里推导：`verifyBinding` / `deliver` 由 Host 注入（既有 `NativePluginAuthority`
//   直接满足），读取前复核一次，`deliver` 在读取前后再各复核一次；撤权、重装、附件换代或
//   租约轮换期间读到的内容不交付。
// - 会话归属来自 `SessionStorePort.getSession`；正文只走加载投影、持久消息或限定 Pi 读口。
//   不 resume Agent、不建 runtime record、不读 session_entry/附件存储。
// - 工作区核对只认 `SessionInfo` 的权威目录规则（identity → path → directory，与
//   `listSessions` 的工作区过滤同一表达式）；取不到 key 时 fail closed，不猜测。
// - 可见性、截断、分页/搜索与游标语义全部留在 `plugin-session-history.ts`，这里不复制 DTO。
import { getPluginUiCapability, type SessionId, type SessionInfo } from "@picode/contracts";
import type { NativePluginBinding } from "@picode/pi-host";
import { isRemoteWorkspaceIdentity } from "@picode/shared";
import type { ConversationRow } from "@picode/shared/picode-protocol-v4";
import { z } from "zod";
import {
  PluginSessionHistoryError,
  readPluginSessionHistoryOverview,
  readPluginSessionHistoryPage,
  searchPluginSessionHistory,
  type PersistedSessionHistorySource,
  type PluginSessionHistoryOverview,
  type PluginSessionHistoryPage,
  type PluginSessionHistoryReadOptions,
  type PluginSessionHistorySearchPage,
} from "./plugin-session-history.js";

/** 交付历史所需的唯一能力 ID；授权目标必须是当前契约的该能力。 */
export const NATIVE_PLUGIN_HISTORY_CAPABILITY_ID = "session.read";

/** 插件可提交的历史请求：只有查询形状，没有身份字段。 */
export const nativePluginHistoryRequestSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("overview") }),
  z.strictObject({
    kind: z.literal("page"),
    cursor: z.string().min(1).optional(),
    limit: z.number().optional(),
  }),
  z.strictObject({
    cursor: z.string().min(1).optional(),
    kind: z.literal("search"),
    limit: z.number().optional(),
    query: z.string(),
  }),
]);

export type NativePluginHistoryRequest = z.infer<typeof nativePluginHistoryRequestSchema>;

export type NativePluginHistoryDispatchErrorCode =
  | "history_request_invalid"
  | "history_capability_invalid"
  | "history_scope_invalid"
  | "history_workspace_mismatch"
  | "history_workspace_unverifiable";

/** 适配器自有门禁错误；授权与历史错误按原样上抛，不在这里包装。 */
export class NativePluginHistoryDispatchError extends Error {
  constructor(
    readonly code: NativePluginHistoryDispatchErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "NativePluginHistoryDispatchError";
  }
}

/**
 * 宿主的授权端口：`NativePluginAuthority` 的结构已直接满足它。
 * 只暴露本适配器需要的两个动作，避免把签发票据、帧交付等 Host 内部能力带进来。
 */
export interface NativePluginHistoryAuthority {
  /** 既有 `NativePluginAuthority.verifyBinding`：签发、安装代次、附件、租约与撤权。 */
  verifyBinding(binding: NativePluginBinding): unknown;
  /** 既有 `NativePluginAuthority.deliver`：执行前与交付前各复核一次。 */
  deliver<T>(binding: NativePluginBinding, input: { produce: () => Promise<T> }): Promise<T>;
}

/**
 * 内容源接线：历史派发与用户选区派发各有自己的授权端口，但读口完全相同。
 */
export interface PluginSessionReadWiring {
  /** 权威会话归属与持久消息读口。 */
  source: PersistedSessionHistorySource;
  /**
   * 取消信号：读取前、正文读取前后与取投影行前各检查一次。
   * 已开始的存储读取原地完成，但迟到结果不交付。
   */
  signal?: AbortSignal;
  /**
   * 会话已加载时的 V4 投影行（内存事实）。返回 `undefined` 时回落权威冷读；
   * 插件不能提供行，也不能借它指定内容源。
   */
  activeRows?: (sessionId: SessionId) => readonly ConversationRow[] | undefined;
  readPiHistory?: import("@picode/pi-host").HostSessionRegistry["readScopedSessionHistory"];
}

export interface NativePluginHistoryDispatchOptions extends PluginSessionReadWiring {
  /** Host 装配阶段签发的绑定：本适配器唯一接受的身份来源。 */
  binding: NativePluginBinding;
  authority: NativePluginHistoryAuthority;
}

export type NativePluginHistoryResult =
  | { kind: "overview"; overview: PluginSessionHistoryOverview }
  | { kind: "page"; page: PluginSessionHistoryPage }
  | { kind: "search"; page: PluginSessionHistorySearchPage };

/**
 * 交付一次已授权的历史读取。
 *
 * 顺序：取消检查 → 解析严格载荷 → 校验绑定目标与会话作用域 → 读取前复核 → 读取（会话
 * 事实、工作区核对、历史投影）→ 交付前复核 → 返回 DTO。任一环节不一致都以错误结束，
 * 不返回部分结果。
 */
export async function dispatchNativePluginHistory(
  options: NativePluginHistoryDispatchOptions,
  payload: unknown,
): Promise<NativePluginHistoryResult> {
  options.signal?.throwIfAborted();
  const request = parseNativePluginHistoryRequest(payload);
  const binding = options.binding;
  const sessionId = boundSessionId(binding);

  // 读取前复核：撤权、重装、附件换代或租约轮换时连会话读口都不碰。
  options.authority.verifyBinding(binding);

  return options.authority.deliver(binding, {
    produce: async (): Promise<NativePluginHistoryResult> => {
      const read: PluginSessionHistoryReadOptions = pluginSessionReadOptions(
        options,
        binding,
        sessionId,
        (session) => assertBoundWorkspace(binding, session),
      );
      return readNativePluginHistoryRequest(request, read, sessionId);
    },
  });
}

/**
 * 一次已授权读取的 DTO 映射：三种请求形状 → 既有历史读口。
 * 活会话派发与无运行时的冷会话直读（`native-plugin-cold-session-history.ts`）共用这一份，
 * 不各写一套分页/搜索调用，也不在这里改写游标。
 */
export async function readNativePluginHistoryRequest(
  request: NativePluginHistoryRequest,
  read: PluginSessionHistoryReadOptions,
  sessionId: SessionId,
): Promise<NativePluginHistoryResult> {
  switch (request.kind) {
    case "overview":
      return {
        kind: "overview",
        overview: await readPluginSessionHistoryOverview({ ...read, sessionId }),
      };
    case "page":
      return {
        kind: "page",
        page: await readPluginSessionHistoryPage({
          ...read,
          cursor: request.cursor,
          limit: request.limit,
          sessionId,
        }),
      };
    case "search":
      return {
        kind: "search",
        page: await searchPluginSessionHistory({
          ...read,
          cursor: request.cursor,
          limit: request.limit,
          query: request.query,
          sessionId,
        }),
      };
  }
}

function parseNativePluginHistoryRequest(payload: unknown): NativePluginHistoryRequest {
  const parsed = nativePluginHistoryRequestSchema.safeParse(payload);
  if (!parsed.success) {
    // 不回显校验明细：载荷可能带着插件想塞进来的身份字段。
    throw new NativePluginHistoryDispatchError(
      "history_request_invalid",
      "Plugin history request must be exactly one of overview/page/search",
    );
  }
  return parsed.data;
}

/**
 * 绑定的目标会话。只接受当前契约的 `session.read` 与带会话/工作区的 `session` 作用域：
 * `session.read` 之外的绑定、legacy kind、工作区级或资源级作用域都不能读会话历史。
 */
function boundSessionId(binding: NativePluginBinding): SessionId {
  const capability = getPluginUiCapability(NATIVE_PLUGIN_HISTORY_CAPABILITY_ID);
  if (!capability) {
    throw new NativePluginHistoryDispatchError(
      "history_capability_invalid",
      `Published plugin capability is unavailable: ${NATIVE_PLUGIN_HISTORY_CAPABILITY_ID}`,
    );
  }
  if (
    binding.target.family !== "capability" ||
    binding.target.id !== capability.id ||
    binding.target.version !== capability.contractVersion
  ) {
    throw new NativePluginHistoryDispatchError(
      "history_capability_invalid",
      `Plugin binding does not target the published ${capability.id} contract: ${binding.pluginId}`,
    );
  }
  const scope = binding.scope;
  if (scope.kind !== "session" || !scope.sessionId?.trim() || !scope.workspaceKey?.trim()) {
    throw new NativePluginHistoryDispatchError(
      "history_scope_invalid",
      `Plugin history binding is not a session scope with a workspace: ${binding.pluginId}`,
    );
  }
  return scope.sessionId as SessionId;
}

/**
 * 内容源与授权门禁的接线：3.3 的历史分页与用户选区证明链共用这一份。
 *
 * 内容源由宿主按「谁是转录所有者」选择（活跃投影 → 限定 Pi 转录 → 持久消息），插件不能指定；
 * 归属核对的稳定码因能力而异，由调用方传入自己的 `authorizeSession`。
 */
export function pluginSessionReadOptions(
  options: PluginSessionReadWiring,
  binding: NativePluginBinding,
  sessionId: SessionId,
  authorizeSession: (session: SessionInfo) => boolean,
): PluginSessionHistoryReadOptions {
  const source = options.source;
  const signal = options.signal;
  const readPiContent = async (): Promise<string | undefined> => {
    signal?.throwIfAborted();
    if (!options.readPiHistory || !binding.scope.workspaceKey) return undefined;
    let stored;
    try {
      stored = await options.readPiHistory({ sessionId, identity: binding.scope.workspaceKey });
    } catch (cause) {
      throw new PluginSessionHistoryError(
        "history_jsonl_unreadable",
        "Pi session history unavailable",
        null,
        { cause },
      );
    }
    signal?.throwIfAborted();
    return stored.status === "found" ? stored.content : undefined;
  };
  return {
    source: {
      getSession: (id) => source.getSession(id),
      async messages(input) {
        signal?.throwIfAborted();
        const messages = await source.messages(input);
        signal?.throwIfAborted();
        return messages;
      },
    },
    content: () => {
      signal?.throwIfAborted();
      const rows = options.activeRows?.(sessionId);
      return rows ? { kind: "active", rows } : undefined;
    },
    readPiContent,
    // 正文读取前先核对归属：越界会话连 `messages` 都不读。
    authorizeSession: (session) => {
      signal?.throwIfAborted();
      return authorizeSession(session);
    },
  };
}

/**
 * 会话的权威工作区 key，与 `listSessions` 的工作区过滤同一表达式：
 * 有身份按身份隔离（远端工作区不以路径认亲），否则 `path` 是工作区路径的遗留镜像，
 * `directory` 是会话 cwd。两者都是 Host 用同一个 `workspacePath` 写入的值。
 *
 * 唯一所有者：本文件与 `native-plugin-stored-session.ts` 共用这一份表达式，不各写一套归一化。
 */
export function authoritativeSessionWorkspaceKey(session: SessionInfo): string | null {
  // 逐字段去空白后取第一个非空值：whitespace-only 的 `path` 不能顶掉可用的 `directory`。
  const key = session.workspaceID?.trim() || session.path?.trim() || session.directory?.trim();
  return key ? key : null;
}

/**
 * 工作区核对：严格相等，不做大小写、分隔符或 `realpath` 归一。
 * Host 的 `workspaceKey` 就是 `workspaceIdentity?.trim() || workspacePath`；另建一份归一化
 * key 会与该语义分叉，把不同工作区认成同一个，所以字符串不一致即按越界拒绝。
 */
function assertBoundWorkspace(binding: NativePluginBinding, session: SessionInfo): boolean {
  const bound = binding.scope.workspaceKey?.trim();
  if (!bound) {
    throw new NativePluginHistoryDispatchError(
      "history_scope_invalid",
      `Plugin history binding carries no workspace key: ${binding.pluginId}`,
    );
  }
  if (!authoritativeSessionWorkspaceKey(session)) {
    // 三个字段都为空：无法证明归属，fail closed，不放行也不猜。
    throw new NativePluginHistoryDispatchError(
      "history_workspace_unverifiable",
      `Session carries no authoritative workspace key: ${session.id}`,
    );
  }
  if (!isSessionWorkspaceBound(bound, session)) {
    throw new NativePluginHistoryDispatchError(
      "history_workspace_mismatch",
      `Session is outside the bound workspace: ${session.id}`,
    );
  }
  return true;
}

/**
 * 会话是否被该工作区证明：空 key、远端身份与不相等都按「不属于」结束。
 * 归一化表达式只有 `authoritativeSessionWorkspaceKey` 一份（identity → path → directory）；
 * 活会话派发、存储会话解析与冷会话直读都调用本函数，不各写一套比较。
 */
export function isSessionWorkspaceBound(workspaceKey: string, session: SessionInfo): boolean {
  const bound = workspaceKey.trim();
  const actual = authoritativeSessionWorkspaceKey(session);
  if (!bound || !actual) return false;
  // 旧远端记录可能尚未搬迁 identity；不能用其本地路径镜像验证正文权限。
  const sessionDirectory = session.directory?.trim();
  return (
    actual === bound &&
    !isRemoteWorkspaceIdentity(actual) &&
    (sessionDirectory === undefined || !isRemoteWorkspaceIdentity(sessionDirectory))
  );
}
