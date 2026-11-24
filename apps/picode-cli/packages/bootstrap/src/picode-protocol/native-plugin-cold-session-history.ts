// OpenSpec `add-native-plugin-platform` 3.3「冷会话历史直读」的 Host 侧入口。
//
// 只做一件事：本 Host 没有该会话的 owner 租约时，仍然按 `session.read` 交付一次历史。
// - 身份只来自 Host：工作区来自已认证附件，会话来自用户当前选中的那一行，插件与贡献来自
//   Host 装配的代次。载荷只有查询形状（`nativePluginHistoryRequestSchema`），多一个字段就因
//   `strictObject` 校验失败；这里没有第二个可由调用方扩大目标的入口。
// - 授权是请求内的：读取前与交付前各取一次 `withStoredSessionReadScope`，每次只在该同步
//   回调里签发一份 `session.read` 绑定、复核一次、立即归还。窗口之间不持有租约，因此冷读
//   不会被别的面板误认为活会话，也不会顶替真实会话登记；也不存在跨请求的冷会话 owner。
// - 归属证明复用 `native-plugin-stored-session.ts` 的两个事实（会话元数据 + 工作区限定
//   Pi JSONL）；历史读口自己再核对一次工作区，窗口与 `getSession` 之间的元数据改写同样
//   fail closed。
// - 可见性、截断、分页/搜索与游标语义全部留在 `plugin-session-history.ts`；请求→DTO 的
//   映射与工作区表达式复用 `native-plugin-history-dispatch.ts`，本层不复制 DTO 与归一化。
// - 不 resume Agent、不建 runtime record、不启动扩展、runner 或 MCP，也不写任何存储。
import { getPluginUiCapability, type SessionId, type SessionInfo } from "@picode/contracts";
import type { HostSessionRegistry, NativePluginScope } from "@picode/pi-host";
import {
  NATIVE_PLUGIN_HISTORY_CAPABILITY_ID,
  isSessionWorkspaceBound,
  nativePluginHistoryRequestSchema,
  readNativePluginHistoryRequest,
  type NativePluginHistoryRequest,
  type NativePluginHistoryResult,
} from "../picode-protocol-v4/native-plugin-history-dispatch.js";
import {
  PluginSessionHistoryError,
  type PersistedSessionHistorySource,
  type PluginSessionHistoryReadOptions,
} from "../picode-protocol-v4/plugin-session-history.js";
import type { NativePluginRuntimeAuthority } from "./native-plugin-runtime-authority.js";
import type {
  NativePluginStoredSessionResolution,
  NativePluginStoredSessionResolver,
} from "./native-plugin-stored-session.js";

/**
 * 冷读自有门禁的稳定码；与 `NativePluginPanelErrorCode` 同名同义，调用方可以直接透传。
 * 授权错误（`plugin_authority_*`、`plugin_runtime_surface_unknown`）与历史错误
 * （`PluginSessionHistoryError` 的 `history_*`）按原样上抛，不在这里包装或改写。
 */
export type NativePluginColdSessionHistoryErrorCode =
  | "plugin_capability_invalid"
  | "plugin_capability_detached"
  | "plugin_capability_unavailable"
  | "plugin_capability_unsupported"
  | "plugin_capability_revoked"
  | "plugin_capability_stale_install";

export class NativePluginColdSessionHistoryError extends Error {
  constructor(
    readonly code: NativePluginColdSessionHistoryErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "NativePluginColdSessionHistoryError";
  }
}

export interface NativePluginColdSessionHistoryOptions {
  /** Host 为该真实连接登记的附件；只用于签发本次绑定。 */
  attachmentId: string;
  /** Host 装配阶段选定、且声明 `session.read` 的面板贡献。 */
  contributionId: string;
  /** Host 装配阶段选定的插件；不取插件自报的 ID。 */
  pluginId: string;
  /** Host 已核对的面板目标：工作区来自附件，会话来自目标行。 */
  sessionId: string;
  workspaceKey: string;
  /** 两个事实的归属证明（`resolveNativePluginStoredSessionScope`）。 */
  resolveStoredSession: NativePluginStoredSessionResolver;
  /** 与活会话路径同一份权威持久读口。 */
  source: PersistedSessionHistorySource;
  readPiHistory?: HostSessionRegistry["readScopedSessionHistory"];
  /** 请求内作用域与绑定的唯一签发者。 */
  runtime: NativePluginRuntimeAuthority;
  /** 取消信号：载荷、归属、窗口与正文读取前后各检查一次。 */
  signal?: AbortSignal;
}

/** 读取前窗口留下的那一代标量：只用于交付前比对，不含绑定、令牌或订阅。 */
interface ColdReadAuthorization {
  assemblyId?: string;
  attachmentGeneration: number;
  epoch: number;
  installDigest: string;
  installIdentity: string;
  viewId: string;
}

interface ColdReadTarget {
  sessionId: string;
  workspaceKey: string;
}

/**
 * 交付一次冷会话历史读取。
 *
 * 顺序是硬约束：取消检查 → 严格载荷 → 读取前授权窗口 → 归属证明（两个事实）→ 冷读 →
 * 交付前授权窗口 → 返回 DTO。任一环节不一致都以错误结束，不返回部分结果。
 */
export async function readNativePluginColdSessionHistory(
  options: NativePluginColdSessionHistoryOptions,
  payload: unknown,
): Promise<NativePluginHistoryResult> {
  options.signal?.throwIfAborted();
  const request = parseColdHistoryRequest(payload);
  const target: ColdReadTarget = {
    sessionId: options.sessionId.trim(),
    workspaceKey: options.workspaceKey.trim(),
  };
  if (!target.sessionId || !target.workspaceKey) {
    throw detached("Plugin cold history target is empty");
  }

  // 读取前窗口：先授权再碰存储。撤权、非本附件、旧安装代次与已有活会话都在这里结束，
  // 归属解析与正文读取一次都不发生。
  const authorized = authorizeColdRead(options, target);

  // 归属证明：两个事实都成立才继续；窗口期间发生的换代由交付前窗口收口。
  await proveStoredSessionScope(options, target);

  options.signal?.throwIfAborted();
  const reader = coldReadOptions(options, target);
  const result = await readNativePluginHistoryRequest(
    request,
    reader,
    target.sessionId as SessionId,
  );
  options.signal?.throwIfAborted();

  // 交付前窗口：重新签发并复核，再与读取前那一代比对；读取期间的任何换代都不交付。
  assertSameAuthorization(authorized, authorizeColdRead(options, target));
  return result;
}

/**
 * 归属证明：解析器必须回答「正是本次这个会话与这个工作区」。
 * 解析成功的是另一个会话或工作区时同样不放宽；读失败不是「没有历史」，按不可用结束。
 */
async function proveStoredSessionScope(
  options: NativePluginColdSessionHistoryOptions,
  target: ColdReadTarget,
): Promise<void> {
  let resolution: NativePluginStoredSessionResolution;
  try {
    resolution = await options.resolveStoredSession(target);
  } catch (cause) {
    throw new NativePluginColdSessionHistoryError(
      "plugin_capability_unavailable",
      "Stored session scope is unreadable",
      { cause },
    );
  }
  options.signal?.throwIfAborted();
  if (
    resolution.status !== "verified" ||
    resolution.scope.sessionId !== target.sessionId ||
    resolution.scope.workspaceKey !== target.workspaceKey
  ) {
    throw detached("Plugin cold history target is not a verified stored session of this workspace");
  }
}

/**
 * 一次请求内授权窗口：借出作用域 → 签发 `session.read` → 权威复核 → 记录标量 → 归还。
 *
 * 全程同步（`withStoredSessionReadScope` 的约束）：签发要求作用域已有 owner 租约，而该租约
 * 只在这个回调里存在。作用域已有活会话 owner 时 `withStoredSessionReadScope` 返回
 * `undefined`，调用方必须走活会话路径，这里不换代、不顶替。
 */
function authorizeColdRead(
  options: NativePluginColdSessionHistoryOptions,
  target: ColdReadTarget,
): ColdReadAuthorization {
  const capability = getPluginUiCapability(NATIVE_PLUGIN_HISTORY_CAPABILITY_ID);
  if (!capability) {
    throw new NativePluginColdSessionHistoryError(
      "plugin_capability_unsupported",
      `Published plugin capability is unavailable: ${NATIVE_PLUGIN_HISTORY_CAPABILITY_ID}`,
    );
  }
  const scope: NativePluginScope = { kind: "session", ...target };
  const authorized = options.runtime.withStoredSessionReadScope(target, () => {
    const binding = options.runtime.issueBinding({
      attachmentId: options.attachmentId,
      contributionId: options.contributionId,
      pluginId: options.pluginId,
      scope,
      target: { family: "capability", id: capability.id, version: capability.contractVersion },
    });
    try {
      // 权威复核：授权库存、安装代次、附件代次与本次请求内租约逐项对照。
      options.runtime.authority.authorize(binding, scope);
      return {
        assemblyId: binding.assemblyId,
        attachmentGeneration: binding.attachment.generation,
        epoch: binding.epoch,
        installDigest: binding.installDigest,
        installIdentity: binding.installIdentity,
        viewId: binding.viewId,
      };
    } finally {
      options.runtime.authority.releaseBinding(binding.bindingId);
    }
  });
  if (!authorized) {
    throw detached("Plugin cold history target is not a detached stored session");
  }
  return authorized;
}

/** 读取前后两代必须逐项一致：附件换代、授权 epoch 前进与安装代次前进都不交付。 */
function assertSameAuthorization(
  before: ColdReadAuthorization,
  after: ColdReadAuthorization,
): void {
  if (before.attachmentGeneration !== after.attachmentGeneration) {
    throw detached("Plugin client attachment changed while reading session history");
  }
  if (before.epoch !== after.epoch) {
    throw new NativePluginColdSessionHistoryError(
      "plugin_capability_revoked",
      "Plugin authorization changed while reading session history",
    );
  }
  if (
    before.assemblyId !== after.assemblyId ||
    before.installDigest !== after.installDigest ||
    before.installIdentity !== after.installIdentity ||
    before.viewId !== after.viewId
  ) {
    throw new NativePluginColdSessionHistoryError(
      "plugin_capability_stale_install",
      "Plugin install generation changed while reading session history",
    );
  }
}

/**
 * 冷读的历史读口：没有活投影行（`content` 缺省），内容源只能是持久消息或 Pi 转录。
 * 工作区核对在正文读取之前执行，越界会话连 `source.messages` 都不读。
 */
function coldReadOptions(
  options: NativePluginColdSessionHistoryOptions,
  target: ColdReadTarget,
): PluginSessionHistoryReadOptions {
  const { signal, readPiHistory } = options;
  return {
    source: options.source,
    authorizeSession: (session: SessionInfo): boolean => {
      signal?.throwIfAborted();
      if (!isSessionWorkspaceBound(target.workspaceKey, session)) {
        throw detached(`Session is outside the stored session workspace: ${session.id}`);
      }
      return true;
    },
    readPiContent: async () => {
      signal?.throwIfAborted();
      if (!readPiHistory) return undefined;
      let stored;
      try {
        stored = await readPiHistory({
          identity: target.workspaceKey,
          sessionId: target.sessionId,
        });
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
    },
  };
}

function parseColdHistoryRequest(payload: unknown): NativePluginHistoryRequest {
  const parsed = nativePluginHistoryRequestSchema.safeParse(payload);
  if (!parsed.success) {
    // 不回显校验明细：载荷可能带着调用方想塞进来的身份字段。
    throw new NativePluginColdSessionHistoryError(
      "plugin_capability_invalid",
      "Plugin cold history request must be exactly one of overview/page/search",
    );
  }
  return parsed.data;
}

function detached(message: string): NativePluginColdSessionHistoryError {
  return new NativePluginColdSessionHistoryError("plugin_capability_detached", message);
}
