// OpenSpec `add-native-plugin-platform` 3.3「Session history and search」的用户选区交付适配器。
//
// 只做一件事：把 Host 装配阶段签发的 `NativePluginBinding` 接到「用户明确交付的可见正文选段」上。
// - 身份只来自绑定：目标会话是 `scope.sessionId`，工作区是 `scope.workspaceKey`。载荷是严格空
//   对象，插件不能指定「读哪一条」，也不能用消息 ID 探别的内容。
// - 授权不在这里推导：`verifyBinding` / `deliver` 由 Host 注入，读取前复核一次，`deliver` 在
//   读取前后再各复核一次；撤权、重装、附件换代或租约轮换期间读到的内容不交付。
// - 「交付」这个事实归权威会话转录：composer 把 `# userselect:` 块拼进用户消息正文，块随消息
//   落盘，解析器只有 `@picode/shared` 的一份实现。读取不依赖 UI 内存、选区登记表或订阅水位。
// - 证明链：从新到旧找第一条带交付块的可见用户行（交付行），块里每条选段都必须出现在**更早**
//   的可见用户/助手正文原文里（严格子串）。交付行自己含这段文本，因此不参与自证。
// - 可见性与截断沿用 3.3 历史（`plugin-session-history.ts` 的可见正文原文读口）；发布条目只有
//   `{ messageId, role, text, truncated }`，路径、行号、思考与工具载荷都不发布。
import { getPluginUiCapability, type SessionId, type SessionInfo } from "@picode/contracts";
import type { NativePluginBinding } from "@picode/pi-host";
import {
  NATIVE_PLUGIN_SELECTION_MAX_ENTRIES,
  parseDeliveredConversationSelections,
  type DeliveredConversationSelection,
  type ZCodeNativePluginSessionSelectionResult,
} from "@picode/shared";
import type { ConversationRow } from "@picode/shared/picode-protocol-v4";
import { z } from "zod";
import {
  authoritativeSessionWorkspaceKey,
  isSessionWorkspaceBound,
  pluginSessionReadOptions,
  type PluginSessionReadWiring,
} from "./native-plugin-history-dispatch.js";
import {
  readPluginSessionVisibleText,
  truncateVisibleText,
  type PluginSessionVisibleTextRow,
} from "./plugin-session-history.js";

/** 交付用户选区所需的唯一能力 ID；授权目标必须是公开目录里当前契约的该能力。 */
export const NATIVE_PLUGIN_SELECTION_CAPABILITY_ID = "session.selection.read";

/** 插件可提交的选区载荷：严格空对象，多一个字段就按无效请求拒绝。 */
export const nativePluginSessionSelectionRequestSchema = z.strictObject({});

export type NativePluginSessionSelectionDispatchErrorCode =
  | "selection_request_invalid"
  | "selection_capability_invalid"
  | "selection_scope_invalid"
  | "selection_workspace_mismatch"
  | "selection_workspace_unverifiable";

/** 适配器自有门禁错误；授权、会话不存在与 JSONL 不可读按原码上抛，不在这里包装。 */
export class NativePluginSessionSelectionDispatchError extends Error {
  constructor(
    readonly code: NativePluginSessionSelectionDispatchErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "NativePluginSessionSelectionDispatchError";
  }
}

/**
 * 宿主的授权端口：`NativePluginAuthority` 的结构已直接满足它。
 * 只暴露读取需要的两个动作，不把签发票据、帧交付等 Host 内部能力带进来。
 */
export interface NativePluginSessionSelectionAuthority {
  verifyBinding(binding: NativePluginBinding): unknown;
  deliver<T>(binding: NativePluginBinding, input: { produce: () => Promise<T> }): Promise<T>;
}

export interface NativePluginSessionSelectionDispatchOptions extends PluginSessionReadWiring {
  /** Host 装配阶段签发的绑定：本适配器唯一接受的身份来源。 */
  binding: NativePluginBinding;
  authority: NativePluginSessionSelectionAuthority;
}

/** 公开 DTO 就是共享协议的 schema：本层不多发一个字段。 */
export type NativePluginSessionSelectionResult = ZCodeNativePluginSessionSelectionResult;

/**
 * 交付一次已授权的用户选区读取。
 *
 * 顺序：取消检查 → 严格空载荷 → 校验绑定目标与会话作用域 → 读取前复核 → 读取可见正文原文 →
 * 证明链 → 交付前复核 → 返回 DTO。任一环节不一致都以错误结束，不返回部分结果。
 */
export async function dispatchNativePluginSessionSelection(
  options: NativePluginSessionSelectionDispatchOptions,
  payload: unknown,
): Promise<NativePluginSessionSelectionResult> {
  options.signal?.throwIfAborted();
  assertEmptyRequest(payload);
  const binding = options.binding;
  const sessionId = boundSessionId(binding);

  // 读取前复核：撤权、重装、附件换代或租约轮换时连会话读口都不碰。
  options.authority.verifyBinding(binding);

  return options.authority.deliver(binding, {
    produce: async (): Promise<NativePluginSessionSelectionResult> => {
      options.signal?.throwIfAborted();
      const visible = await readPluginSessionVisibleText({
        ...pluginSessionReadOptions(options, binding, sessionId, (session) =>
          assertBoundWorkspace(binding, session),
        ),
        sessionId,
      });
      options.signal?.throwIfAborted();
      return selectLatestDelivery(visible.rows, visible.sessionId);
    },
  });
}

function assertEmptyRequest(payload: unknown): void {
  if (!nativePluginSessionSelectionRequestSchema.safeParse(payload).success) {
    // 不回显校验明细：载荷可能带着插件想塞进来的身份字段。
    throw new NativePluginSessionSelectionDispatchError(
      "selection_request_invalid",
      "Plugin session selection request must be an empty object",
    );
  }
}

/**
 * 绑定的目标会话。只接受当前契约的 `session.selection.read` 与带会话/工作区的 `session` 作用域：
 * 别的能力、legacy kind 绑定、工作区级或资源级作用域都不能读会话选区。
 */
function boundSessionId(binding: NativePluginBinding): SessionId {
  const capability = getPluginUiCapability(NATIVE_PLUGIN_SELECTION_CAPABILITY_ID);
  if (!capability) {
    throw new NativePluginSessionSelectionDispatchError(
      "selection_capability_invalid",
      `Published plugin capability is unavailable: ${NATIVE_PLUGIN_SELECTION_CAPABILITY_ID}`,
    );
  }
  if (
    binding.target.family !== "capability" ||
    binding.target.id !== capability.id ||
    binding.target.version !== capability.contractVersion
  ) {
    throw new NativePluginSessionSelectionDispatchError(
      "selection_capability_invalid",
      `Plugin binding does not target the published ${capability.id} contract: ${binding.pluginId}`,
    );
  }
  const scope = binding.scope;
  if (scope.kind !== "session" || !scope.sessionId?.trim() || !scope.workspaceKey?.trim()) {
    throw new NativePluginSessionSelectionDispatchError(
      "selection_scope_invalid",
      `Plugin selection binding is not a session scope with a workspace: ${binding.pluginId}`,
    );
  }
  return scope.sessionId as SessionId;
}

/**
 * 工作区核对：与会话列表、历史读取同一表达式（`isSessionWorkspaceBound`），严格相等，
 * 不做大小写、分隔符或 `realpath` 归一。取不到 key 时 fail closed。
 */
function assertBoundWorkspace(binding: NativePluginBinding, session: SessionInfo): boolean {
  const bound = binding.scope.workspaceKey?.trim();
  if (!bound) {
    throw new NativePluginSessionSelectionDispatchError(
      "selection_scope_invalid",
      `Plugin selection binding carries no workspace key: ${binding.pluginId}`,
    );
  }
  if (!authoritativeSessionWorkspaceKey(session)) {
    // 三个字段都为空：无法证明归属，fail closed，不放行也不猜。
    throw new NativePluginSessionSelectionDispatchError(
      "selection_workspace_unverifiable",
      `Session carries no authoritative workspace key: ${session.id}`,
    );
  }
  if (!isSessionWorkspaceBound(bound, session)) {
    throw new NativePluginSessionSelectionDispatchError(
      "selection_workspace_mismatch",
      `Session is outside the bound workspace: ${session.id}`,
    );
  }
  return true;
}

/**
 * 最近一次交付：活跃分支上从新到旧找第一条带交付块的可见用户行。
 *
 * 交付行必须自己是一条可见真实用户输入——思考、工具与结构行既不是交付者，也不作证据。
 * 找不到可读交付块时回答 `empty`：不发布任何正文，也不用旧分支的块顶替。
 */
function selectLatestDelivery(
  rows: readonly PluginSessionVisibleTextRow[],
  sessionId: string,
): NativePluginSessionSelectionResult {
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index]!;
    if (row.role !== "user") continue;
    const parsed = parseDeliveredConversationSelections(row.text);
    if (parsed.status !== "delivered") continue;
    // 证据只认用户看到的正文：更早的用户行同样按可见正文取，交付块（含旧选段的 JSON）
    // 不是可见正文，不能拿去给后面的选段作证。
    const earlier = rows.slice(0, index).map((candidate) => ({
      ...candidate,
      text: parseDeliveredConversationSelections(candidate.text).visibleContent,
    }));
    return proveSelections(parsed.selections, earlier, sessionId, row);
  }
  return { kind: "empty" };
}

/** 逐条证明：证据行必须更早、必须是可见用户/助手正文、必须严格包含该选段。 */
function proveSelections(
  selections: readonly DeliveredConversationSelection[],
  earlier: readonly PluginSessionVisibleTextRow[],
  sessionId: string,
  delivery: PluginSessionVisibleTextRow,
): NativePluginSessionSelectionResult {
  const seen = new Set<string>();
  const accepted: Extract<NativePluginSessionSelectionResult, { kind: "selection" }>["selections"] =
    [];
  let excludedCount = 0;

  for (const selection of selections) {
    // 文件选段属于 `workspace.selection.read`，这条能力不发布路径；空文本、重复与超限条目
    // 同样只计数，不合成占位内容。
    const text = selection.text;
    if (selection.path !== undefined || text.trim().length === 0) {
      excludedCount += 1;
      continue;
    }
    if (seen.has(text)) {
      excludedCount += 1;
      continue;
    }
    seen.add(text);
    const evidence = findEvidence(earlier, text);
    if (!evidence || accepted.length >= NATIVE_PLUGIN_SELECTION_MAX_ENTRIES) {
      excludedCount += 1;
      continue;
    }
    const truncated = truncateVisibleText(text);
    accepted.push({
      messageId: evidence.messageId,
      role: evidence.role,
      text: truncated.text,
      truncated: truncated.truncated,
    });
  }

  return {
    kind: "selection",
    sessionId,
    delivery: { createdAt: delivery.createdAt, messageId: delivery.messageId },
    selections: accepted,
    excludedCount,
  };
}

/**
 * 证据行：更早的可见行里最近的一条包含该选段原文的行。
 * 同一段正文出现多次时取「当前行」（最近的一次），不取最早的历史。
 */
function findEvidence(
  earlier: readonly PluginSessionVisibleTextRow[],
  text: string,
): PluginSessionVisibleTextRow | undefined {
  for (let index = earlier.length - 1; index >= 0; index -= 1) {
    const row = earlier[index]!;
    if (row.text.includes(text)) return row;
  }
  return undefined;
}