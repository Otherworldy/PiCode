import {
  isRemoteWorkspaceIdentity,
  zcodeNativePluginProjectsParamsSchema,
  zcodeNativePluginProjectsResultSchema,
  NATIVE_PLUGIN_PROJECTS_LIMITS,
  type ZCodeNativePluginProjectsPage,
  type ZCodeNativePluginProjectsPageRequest,
  type ZCodeNativePluginProjectsResult,
  type ZCodeNativePluginProjectsView,
  type ZCodeProtocolRequestId,
} from "@picode/shared";
import type { IProjectCatalogReadService } from "#src/project-catalog/contract.js";
import type { ZCodeProtocolClient } from "./picodeProtocolClient.js";

/**
 * 私有 stdio `nativePlugin/readProjects` 的 Host 侧应答（OpenSpec 3.1 的插件项目目录读面）。
 *
 * 窗口 Host 是唯一能回答的一方：只有本窗口托管的**主** stdio 客户端、非远端工作区、且注入的读口
 * 仍是同一个窗口目录时才读取。目标不从帧里取——帧只带空选择器或显式分页选择器，目录恒取 Host 持有的
 * 那一个所有者的已提交快照（与受信附件只读面 `IProjectCatalogReadService` 的 `getSnapshot` 同一入口）。
 *
 * 交付前用共享帧契约复验一次：只有成员 `id` 与类型过线，路径、身份键与别名留在 Host。任何一步失败、
 * 读取抛错、附件在读取期间换代，都只回答「不可用」；分页遇到已过期的修订号也只回答稳定冲突码，
 * 不交付任何成员。该帧不注册为 RPC，渲染器与插件页面都拿不到这个入口。
 */

/** 一次性投影：只保留成员 id 与类型，超出上限的部分不交付并如实标记。 */
export function projectNativePluginProjects(snapshot: {
  revision: number;
  members: readonly { id: string; kind: "local" | "remote" }[];
}): ZCodeNativePluginProjectsView {
  const projects = snapshot.members
    .slice(0, NATIVE_PLUGIN_PROJECTS_LIMITS.maxProjects)
    .map((member) => ({ memberId: member.id, kind: member.kind }));
  return {
    revision: snapshot.revision,
    projects,
    truncated: snapshot.members.length > projects.length,
  };
}

/** 分页分支的两种终态：一页，或「这一页所属的修订号已过期」。 */
export type NativePluginProjectsPageOutcome = Extract<
  ZCodeNativePluginProjectsResult,
  { status: "page" | "failed" }
>;

/**
 * 一页投影：同一所有者快照上的连续成员。修订号不一致时整页拒绝——不交付更旧或更新的成员，
 * 也不重新编号。页位置与 `hasMore` / `nextOffset` 在本函数内推导，调用方不能自报。
 */
export function projectNativePluginProjectsPage(
  snapshot: {
    revision: number;
    members: readonly { id: string; kind: "local" | "remote" }[];
  },
  page: ZCodeNativePluginProjectsPageRequest,
): NativePluginProjectsPageOutcome {
  if (page.revision !== snapshot.revision) return { code: "revision_conflict", status: "failed" };
  // 分页只把同一批有界成员分块交付，不扩大插件可见的目录规模。
  const window = snapshot.members.slice(0, NATIVE_PLUGIN_PROJECTS_LIMITS.maxProjects);
  const limit = page.limit ?? NATIVE_PLUGIN_PROJECTS_LIMITS.defaultPageSize;
  const projects = window
    .slice(page.offset, page.offset + limit)
    .map((member) => ({ memberId: member.id, kind: member.kind }));
  const hasMore = page.offset + projects.length < window.length;
  const view: ZCodeNativePluginProjectsPage = {
    revision: snapshot.revision,
    projects,
    offset: page.offset,
    hasMore,
    ...(hasMore ? { nextOffset: page.offset + projects.length } : {}),
  };
  return { status: "page", view };
}

/**
 * 项目目录只读端口。`authorize` 在读取前后复核同一受信附件；`page` 是显式分页选择器，缺省即整份快照。
 * `undefined` 表示这次读取不可交付（例如窗口 Host 尚未装配完目录所有者）。
 */
export type NativePluginProjectsReader = (call: {
  authorize(): void;
  page?: ZCodeNativePluginProjectsPageRequest;
}) => Promise<NativePluginProjectsReadOutcome | undefined>;

/** 读口能给出的三种已交付结果；「不可用」用 `undefined` 表达，不伪造空目录。 */
export type NativePluginProjectsReadOutcome = Extract<
  ZCodeNativePluginProjectsResult,
  { status: "available" | "page" | "failed" }
>;

export type NativePluginProjectsFailureReason =
  | "invalid-params"
  | "untrusted-client"
  | "invalid-view"
  | "read-failed"
  | "respond-failed";

interface NativePluginProjectsFailure {
  readonly reason: NativePluginProjectsFailureReason;
  readonly error?: unknown;
}

const UNAVAILABLE_RESULT: ZCodeNativePluginProjectsResult = { status: "unavailable" };

interface NativePluginProjectsWorkspace {
  workspaceIdentity?: string;
  /** 远程运行时身份：remote/SSH Agent 不是窗口 Host 的项目目录读方。 */
  remoteSessionId?: string;
  workspacePath?: string;
}

function isLocalWorkspace(workspace: NativePluginProjectsWorkspace): boolean {
  // 空串按无远端会话处理，与其它远端判定一致；非空就是不属本窗口 Host 的读方。
  return (
    !workspace.remoteSessionId && !isRemoteWorkspaceIdentity(workspace.workspaceIdentity ?? "")
  );
}

/** 同一身份（`workspaceIdentity?.trim() || workspacePath`）与同一路径才算同一个工作区绑定。 */
function isSameWorkspace(
  a: NativePluginProjectsWorkspace,
  b: NativePluginProjectsWorkspace,
): boolean {
  return (
    (a.workspacePath ?? "") === (b.workspacePath ?? "") &&
    (a.workspaceIdentity?.trim() ?? "") === (b.workspaceIdentity?.trim() ?? "")
  );
}

/**
 * 生产读方：目录所有者由服务集合装配（`getManagedProjectCatalog` 的同一实例），因此这里取一个
 * 惰性端口——装配完成前的请求回答「不可用」，不伪造空目录。
 */
export function createPluginProjectsReadReader(
  resolveOwner: () => Pick<IProjectCatalogReadService, "getSnapshot"> | undefined,
): NativePluginProjectsReader {
  return async (call) => {
    const owner = resolveOwner();
    if (!owner) return undefined;
    // 读取前后各复核一次：撤权、断开或换代期间读到的目录不交给插件。
    call.authorize();
    const snapshot = await owner.getSnapshot();
    call.authorize();
    // 分页与整份快照都取同一次所有者读取：没有游标缓存，也不另建第二份目录。
    return call.page
      ? projectNativePluginProjectsPage(snapshot, call.page)
      : { status: "available", view: projectNativePluginProjects(snapshot) };
  };
}

export async function respondToNativePluginProjectsRequest(input: {
  client: Pick<ZCodeProtocolClient, "respond" | "transportKind">;
  requestId: ZCodeProtocolRequestId;
  params: unknown;
  /** Host 装配时绑定的工作区（`wireClient` 的那一份）。 */
  workspace: NativePluginProjectsWorkspace;
  /**
   * 调用时复核：该 client 仍是本工作区的 Host 托管主客户端且未释放，
   * 返回该入口当前的有效工作区。缺省即不信任。
   */
  resolveManagedWorkspace?(): NativePluginProjectsWorkspace | undefined;
  /** 缺省即本 Host 不持有窗口项目目录，一律不可用。 */
  read?: NativePluginProjectsReader;
  onFailure?(failure: NativePluginProjectsFailure): void;
}): Promise<void> {
  const { client, onFailure, requestId } = input;

  // 响应不可追回：发送失败只记原因，绝不再补第二个响应（也不会升级成 error response）。
  const respond = async (result: ZCodeNativePluginProjectsResult): Promise<void> => {
    try {
      await client.respond(requestId, result);
    } catch (error) {
      onFailure?.({ error, reason: "respond-failed" });
    }
  };

  // 严格帧：只接受空选择器或显式分页选择器，形状不对就不读目录（含伪造字段的分页请求）。
  const params = zcodeNativePluginProjectsParamsSchema.safeParse(input.params);
  if (!params.success) {
    onFailure?.({ reason: "invalid-params" });
    await respond(UNAVAILABLE_RESULT);
    return;
  }
  const page = "page" in params.data ? params.data.page : undefined;

  const managed = input.resolveManagedWorkspace?.();
  if (
    client.transportKind !== "stdio" ||
    !input.read ||
    !managed ||
    !isLocalWorkspace(input.workspace) ||
    !isSameWorkspace(managed, input.workspace)
  ) {
    onFailure?.({ reason: "untrusted-client" });
    await respond(UNAVAILABLE_RESULT);
    return;
  }

  const authorize = (): void => {
    const current = input.resolveManagedWorkspace?.();
    if (!current || !isLocalWorkspace(current) || !isSameWorkspace(current, managed)) {
      throw new Error("Native plugin project directory attachment is no longer current");
    }
  };

  let result = UNAVAILABLE_RESULT;
  try {
    const outcome = await input.read({ authorize, ...(page ? { page } : {}) });
    // 交付前复核附件/代次：读取期间撤权、断开或换代，这次结果不得交给插件。
    authorize();
    if (outcome !== undefined) {
      const parsed = zcodeNativePluginProjectsResultSchema.safeParse(outcome);
      if (parsed.success) {
        result = parsed.data;
      } else {
        onFailure?.({ reason: "invalid-view" });
      }
    }
  } catch (error) {
    onFailure?.({ error, reason: "read-failed" });
  }
  // 帧契约是最后一道边界：仍不合法就折叠成不可用，不把内部形状透给插件。
  const parsedResult = zcodeNativePluginProjectsResultSchema.safeParse(result);
  await respond(parsedResult.success ? parsedResult.data : UNAVAILABLE_RESULT);
}
