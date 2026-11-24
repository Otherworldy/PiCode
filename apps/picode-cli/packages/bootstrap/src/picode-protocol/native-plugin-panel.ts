import {
  isPluginUiContribution,
  PLUGIN_UI_KIND_VERSION,
  PLUGIN_UI_LIMITS,
  PLUGIN_UI_SESSION_PANEL_RUN_CAPABILITY,
  resolvePluginUiContribution,
  type PluginContribution,
  type PluginUiContribution,
  type PluginUiNode,
} from "@picode/contracts";
import {
  workspaceKey,
  type NativePluginClientAttachment,
  type NativePluginBinding,
  type NativePluginGrantTarget,
  type NativePluginScope,
} from "@picode/pi-host";
import {
  DEFAULT_NATIVE_PLUGIN_PANEL_SLOT,
  NATIVE_PLUGIN_PANEL_LIMIT,
  NATIVE_PLUGIN_PANEL_MESSAGE_SLOT,
  NATIVE_PLUGIN_PANEL_TOOL_SLOT,
  zcodeNativePluginHistoryResultSchema,
  zcodeNativePluginPanelParamsSchema,
  type ZCodeNativePluginPanelOperation,
  type ZCodeNativePluginPanelResult,
  type ZCodeNativePluginPanelSlot,
} from "@picode/shared";
import { attachmentIdFor, isUnsupportedNativePluginScope } from "./native-plugin-attachment.js";
import { NativePluginColdSessionHistoryError } from "./native-plugin-cold-session-history.js";
import {
  NativePluginPanelObservations,
  type NativePluginPanelObservationOptions,
  type NativePluginPanelObservationView,
} from "./native-plugin-panel-observations.js";
import {
  panelErrorCode,
  NativePluginPanelRunnerInstances,
  type NativePluginPanelRunnerBlock,
  type NativePluginPanelSelectionInstance,
  type NativePluginPanelSelectionInstanceInput,
} from "./native-plugin-panel-runner.js";
import type { NativePluginPanelSessionInputPort } from "./native-plugin-panel-input.js";
import type { NativePluginSessionMessageResolver } from "./native-plugin-session-message.js";
import type { NativePluginSessionToolResolver } from "./native-plugin-session-tool.js";
import type { NativePluginRuntimeAuthority } from "./native-plugin-runtime-authority.js";
import type { NativePluginStoredSessionResolver } from "./native-plugin-stored-session.js";

/**
 * 原生会话面板的私有帧（Host→CLI）处理。
 *
 * 两条路径共享同一份附件/作用域校验，但授权不同：
 * - `session.panel.view` 只授权展示声明的原生贡献（`list`/`open` 的视图快照）：扩展点由请求的
 *   `slot` 选择器决定（缺省 `session.panel`，白名单含会话状态胶囊的入口/正文/展开后自动显示
 *   的独立区块、会话页头与输入工具栏的入口组，以及会话消息操作栏），这里从不读会话内容，
 *   也不启动 Agent、runner 或 MCP；
 * - 会话消息操作栏另需手势冻结的 `messageId`：Host 在交付快照前重新证明它属于本会话
 *   （`native-plugin-session-message.ts`），且该扩展点只接受静态贡献，不签发执行实例；
 * - 声明 `runner` 的贡献另外需要 `session.panel.run` 才能执行动作，派发见
 *   `native-plugin-panel-runner.ts`（`open` 附带实例句柄，`invoke`/`close` 只认该实例）。
 *
 * 展示路径按「本 Host 有没有活会话」分两种：
 * - 有 owner 租约：既有活会话路径，可签发 runner 实例；
 * - 没有租约：只有经 `native-plugin-stored-session.ts` 用会话元数据与 Pi JSONL 实际路径同时
 *   证明归属的已存会话才能拿到只读快照——没有实例句柄，作用域只在本次请求内存在，
 *   不把该会话变成活会话，也不放宽到工作区作用域。没有接解析器时仍然是 `detached`。
 *
 * 请求、结果与 `invoke` 的输入都只用共享协议 schema 解析：派发侧不另立一套更宽松的递补
 * 解析器，终态也只发布共享的 `ok` / `error` / `rejected`。
 *
 * 授权约束全部落到既有运行时 owner：真实附件（`attachmentIdFor` + 实际连接代次）、活动会话
 * owner 租约（无活会话时是一次请求内的只读存储会话作用域）、当前装配代次与每次阅前重读的
 * 授权库存。展示用绑定只为本次请求临时签发，`finally` 里立即归还，不返回可复用令牌；
 * 执行实例的绑定由注册表在打开时冻结、关闭时归还。
 */

const PANEL_CAPABILITY_ID = "session.panel.view";
/**
 * 胶囊入口与正文是两个不同贡献：入口用 `bodyContributionId` 显式指向正文。
 * 展开后自动显示的独立区块（`session.capsule.section`）不需要绑定，按同一份授权逐项裁决。
 */
const CAPSULE_ENTRY_SLOT = "session.capsule.entry";
const CAPSULE_BODY_SLOT = "session.capsule.body";
/**
 * 展开后自动显示的独立区块只在真实展开的活会话里挂载：冷会话没有可失效的 owner 租约，
 * 因此没有租约时一律不交付，也不拿存储会话证明降级成可展示（见 `serveStoredSessionPanel`）。
 */
const CAPSULE_SECTION_SLOT = "session.capsule.section";
/** 声明 `runner` 的贡献必须同时声明执行能力，否则不按面板接受。 */
const PANEL_RUN_CAPABILITY_ID = PLUGIN_UI_SESSION_PANEL_RUN_CAPABILITY;
/** 与 shared 协议 `viewJson` 上限一致：超限整体拒绝，不截断。 */
const PANEL_VIEW_JSON_MAX_CHARS = 256_000;
const PANEL_TARGET: NativePluginGrantTarget = {
  family: "capability",
  id: PANEL_CAPABILITY_ID,
  version: 1,
};
/** 宿主当前只实现原生组件渲染器；页面由其它路径负责。 */
const PANEL_HOST_SUPPORT = {
  kindVersion: PLUGIN_UI_KIND_VERSION,
  renderers: ["native"] as const,
};

export type NativePluginPanelErrorCode =
  | "plugin_capability_busy"
  | "plugin_capability_detached"
  | "plugin_capability_target_unverified"
  | "plugin_capability_invalid"
  | "plugin_capability_not_granted"
  | "plugin_capability_revoked"
  | "plugin_capability_untrusted_source"
  | "plugin_capability_unavailable"
  | "plugin_capability_unsupported"
  | "plugin_capability_stale_install"
  | "plugin_capability_too_large";

/**
 * 失败回执：只有稳定 code 与固定文案，不携带插件路径、安装目录、会话内容或内部错误栈。
 */
export type NativePluginPanelOutcome =
  | { status: "ok"; result: NativePluginPanelResult }
  | { status: "error"; code: NativePluginPanelErrorCode; message: string };

const PANEL_ERROR_MESSAGES: Readonly<Record<NativePluginPanelErrorCode, string>> = {
  plugin_capability_busy: "Plugin panel observation is busy",
  plugin_capability_detached: "Plugin panel request is not attached to this connection",
  plugin_capability_invalid: "Plugin panel request is invalid",
  plugin_capability_stale_install: "Plugin panel install generation changed",
  plugin_capability_target_unverified: "Plugin panel target does not belong to this session",
  plugin_capability_too_large: "Plugin panel view exceeds the protocol limit",
  plugin_capability_not_granted: "Plugin panel permission has not been granted",
  plugin_capability_revoked: "Plugin panel permission has been revoked",
  plugin_capability_untrusted_source: "Plugin panel source is not trusted",
  plugin_capability_unavailable: "Plugin panel is not available",
  plugin_capability_unsupported: "Plugin panel is not supported",
};

type StaticPanelResult = Extract<ZCodeNativePluginPanelResult, { status: "opened" }>["panel"];

/** 打开的面板：视图快照只用于展示；`runner` 只在执行授权也已授予时出现。 */
export interface NativePluginPanelOpenedPanel extends StaticPanelResult {
  runner?: NativePluginPanelRunnerBlock;
}

/**
 * 面板结果：`list`/`open` 沿用共享协议形状，`invoke`/`close` 同样是共享协议的 `invoked`/`closed`。
 * 回执只有结构化终态与稳定错误码，不含子进程输出、诊断或会话内容。
 */
export type NativePluginPanelResult =
  | ZCodeNativePluginPanelResult
  | { status: "opened"; panel: NativePluginPanelOpenedPanel };

interface PanelWorkspace {
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
  workspaceKey: string;
}

type PanelOperation = ZCodeNativePluginPanelOperation;
/** 展示路径只接受 list/open：invoke/close 只认已签发实例。 */
type PanelViewOperation = Extract<PanelOperation, { kind: "list" | "open" }>;
type PanelHistoryOperation = Extract<PanelOperation, { kind: "readHistory" }>;
/** 失效观察的基线/停等/归还：与 open 同一份贡献选择器，只多一个不透明水位。 */
type PanelObservationOperation = Extract<
  PanelOperation,
  { kind: "observe" | "await" | "release" }
>;

interface ParsedPanelRequest {
  attachmentId: string;
  connectionGeneration: number;
  operation: PanelOperation;
  sessionId: string;
  workspace: PanelWorkspace;
}

interface PanelTarget {
  attachmentId: string;
  scope: NativePluginScope;
  workspaceKey: string;
  sessionId: string;
}

/** 一个已装配代次（安装副本 + 其贡献声明），只读快照。 */
interface AssembledGeneration {
  pluginId: string;
  contributions: readonly PluginContribution[];
  viewId: string;
}

interface PanelEnvelope {
  attachment: NativePluginClientAttachment;
  target: PanelTarget;
}

interface PanelCandidate {
  contribution: PluginUiContribution;
  /**
   * 同一装配记录（同一插件、同一安装副本）里的全部贡献：胶囊入口到正文的绑定只在这个范围内
   * 解析，因此跨插件与跨代次的引用在这里天然无法命中。
   */
  generation: readonly PluginContribution[];
  pluginId: string;
  runner: boolean;
  view: PluginUiNode;
  viewId: string;
}

function panelError(code: NativePluginPanelErrorCode): NativePluginPanelOutcome {
  return { code, message: PANEL_ERROR_MESSAGES[code], status: "error" };
}

/**
 * 请求信封：只用共享 schema 解析，不在这里另立一套更宽松的递补解析器。
 * 它同样是 invoke/close 的唯一形状来源：多一个自报身份字段或输入超出有界标量都整帧拒绝。
 */
function parsePanelRequest(raw: unknown): ParsedPanelRequest | undefined {
  const parsed = zcodeNativePluginPanelParamsSchema.safeParse(raw);
  if (!parsed.success) return undefined;
  return {
    attachmentId: parsed.data.attachmentId,
    connectionGeneration: parsed.data.connectionGeneration,
    operation: parsed.data.operation,
    sessionId: parsed.data.sessionId,
    workspace: parsed.data.workspace,
  };
}

/**
 * 一个可展示的原生贡献：声明本次请求的扩展点、会话作用域、`session.panel.view`，且声明了宿主
 * 可直接渲染的 `native` 视图（主声明或显式降级项）。声明 `runner` 的条目还必须声明
 * `session.panel.run`，否则不是可执行面板，也不按静态面板接受。
 *
 * 会话消息操作栏（`session.message.actions`）与工具附页（`session.tool.detail`）只接受静态贡献：
 * 本切片没有把选中消息/工具调用交给 runner 的契约（见
 * docs/specs/picode-native-plugin-session-message-actions.md 与
 * docs/specs/picode-native-plugin-session-tool-detail.md），执行就等于对一个它认不出的目标动手，
 * 因此这类条目既不列举也不打开，也不签发任何实例。
 */
function resolvePanelContribution(
  contribution: PluginContribution,
  slot: ZCodeNativePluginPanelSlot,
): { runner: boolean; view: PluginUiNode } | undefined {
  if (!isPluginUiContribution(contribution)) return undefined;
  if (contribution.slot !== slot || contribution.scope !== "session") return undefined;
  if (!contribution.capabilities.includes(PANEL_CAPABILITY_ID)) return undefined;
  const runner = contribution.runner !== undefined;
  if (
    runner &&
    (slot === NATIVE_PLUGIN_PANEL_MESSAGE_SLOT || slot === NATIVE_PLUGIN_PANEL_TOOL_SLOT)
  ) {
    return undefined;
  }
  if (runner && !contribution.capabilities.includes(PANEL_RUN_CAPABILITY_ID)) return undefined;
  const resolution = resolvePluginUiContribution({
    contribution,
    host: PANEL_HOST_SUPPORT,
  });
  if (resolution.status === "unsupported") return undefined;
  if (resolution.declaration.renderer !== "native") return undefined;
  return { runner, view: resolution.declaration.view };
}

function collectCandidates(
  assembled: readonly AssembledGeneration[],
  slot: ZCodeNativePluginPanelSlot,
): PanelCandidate[] {
  const candidates: PanelCandidate[] = [];
  for (const generation of assembled) {
    for (const contribution of generation.contributions) {
      const resolved = resolvePanelContribution(contribution, slot);
      if (!resolved || !isPluginUiContribution(contribution)) continue;
      candidates.push({
        contribution,
        generation: generation.contributions,
        pluginId: generation.pluginId,
        runner: resolved.runner,
        view: resolved.view,
        viewId: generation.viewId,
      });
    }
  }
  // 确定性顺序：与装配/清单遍历顺序无关，列表上限才有稳定含义。
  return candidates.toSorted(
    (left, right) =>
      left.pluginId.localeCompare(right.pluginId) ||
      left.contribution.id.localeCompare(right.contribution.id),
  );
}

/**
 * 临时绑定：签发、复核并交付，最后在 `finally` 里归还（不返回绑定本身）。
 * `viewId` 必须与读取声明时那一代副本一致，避免装配在本次请求中途换代后混代交付。
 */
function withTemporaryBinding<T>(
  runtime: NativePluginRuntimeAuthority,
  target: PanelTarget,
  candidate: { contributionId: string; pluginId: string; viewId: string },
  produce: (binding: NativePluginBinding) => T,
): T {
  const binding = runtime.issueBinding({
    attachmentId: target.attachmentId,
    contributionId: candidate.contributionId,
    pluginId: candidate.pluginId,
    scope: target.scope,
    target: PANEL_TARGET,
  });
  try {
    if (binding.viewId !== candidate.viewId) {
      throw Object.assign(new Error("Plugin panel install generation changed"), {
        code: "plugin_authority_stale_install",
      });
    }
    // 静态投影无异步 IO，不在逐贡献复核期间把执行权交回事件循环。
    runtime.authority.authorize(binding, target.scope);
    const result = produce(binding);
    runtime.authority.authorize(binding, target.scope);
    return result;
  } finally {
    runtime.authority.releaseBinding(binding.bindingId);
  }
}

function listPanels(
  runtime: NativePluginRuntimeAuthority,
  target: PanelTarget,
  assembled: readonly AssembledGeneration[],
  slot: ZCodeNativePluginPanelSlot,
): NativePluginPanelOutcome {
  const panels: Array<{
    bodyContributionId?: string;
    contributionId: string;
    pluginId: string;
    slot: ZCodeNativePluginPanelSlot;
    title: string;
  }> = [];
  for (const candidate of collectCandidates(assembled, slot)) {
    if (panels.length >= NATIVE_PLUGIN_PANEL_LIMIT) break;
    // 胶囊入口必须有一个同一装配代次内可展示的正文：解析不出来就不列举该入口。
    const capsuleBody = slot === CAPSULE_ENTRY_SLOT ? resolveCapsuleBody(candidate) : undefined;
    if (slot === CAPSULE_ENTRY_SLOT && !capsuleBody) continue;
    try {
      // 逐个复核：撤销、旧代次与缺能力的贡献不进入发现结果。
      withTemporaryBinding(
        runtime,
        target,
        {
          contributionId: candidate.contribution.id,
          pluginId: candidate.pluginId,
          viewId: candidate.viewId,
        },
        () => undefined,
      );
      // 正文是另一条贡献，自己也要能被本次授权展示：否则入口点开是空的。
      if (capsuleBody) {
        withTemporaryBinding(
          runtime,
          target,
          {
            contributionId: capsuleBody.contribution.id,
            pluginId: capsuleBody.pluginId,
            viewId: capsuleBody.viewId,
          },
          () => undefined,
        );
      }
    } catch {
      continue;
    }
    panels.push({
      ...(capsuleBody ? { bodyContributionId: capsuleBody.contribution.id } : {}),
      contributionId: candidate.contribution.id,
      pluginId: candidate.pluginId,
      slot,
      // 清单已把标题限制在展示上限内；缺省用贡献 ID，不引入插件自报的其它字段。
      title: candidate.contribution.title ?? candidate.contribution.id,
    });
  }
  return { result: { panels, status: "listed" }, status: "ok" };
}

/**
 * 胶囊入口 → 正文的绑定解析（见 docs/specs/picode-native-plugin-session-capsule.md）。
 *
 * 只在同一装配记录里找目标（同一插件、同一安装副本 = 同一安装代次），目标必须自己是一个
 * 可展示的 `session.capsule.body` 贡献（`session.panel.view`、`session` 作用域、可渲染 native 视图）。
 * 任一项不成立就返回 `undefined`：调用方据此不列举该入口，也不回报任何绑定。
 */
function resolveCapsuleBody(candidate: PanelCandidate): PanelCandidate | undefined {
  const bodyContributionId = candidate.contribution.bodyContributionId;
  if (!bodyContributionId || bodyContributionId === candidate.contribution.id) return undefined;
  const body = candidate.generation.find((entry) => entry.id === bodyContributionId);
  if (!body || !isPluginUiContribution(body)) return undefined;
  const resolved = resolvePanelContribution(body, CAPSULE_BODY_SLOT);
  if (!resolved) return undefined;
  return {
    contribution: body,
    generation: candidate.generation,
    pluginId: candidate.pluginId,
    runner: resolved.runner,
    view: resolved.view,
    viewId: candidate.viewId,
  };
}

function openPanel(
  runtime: NativePluginRuntimeAuthority,
  /** 只读路径没有实例注册表：声明 `runner` 的贡献照旧展示，但没有任何执行句柄。 */
  runnerPanels: NativePluginPanelRunnerInstances | undefined,
  target: PanelTarget,
  assembled: readonly AssembledGeneration[],
  slot: ZCodeNativePluginPanelSlot,
  operation: { contributionId: string; displayOnly?: true | undefined; pluginId: string },
  coldHistoryEnabled = false,
): NativePluginPanelOutcome {
  const generation = assembled.find((entry) => entry.pluginId === operation.pluginId);
  // 插件没有被装配（未安装/未启用/撤销后退役）：与「贡献不存在」区分开，便于客户端提示。
  if (!generation) return panelError("plugin_capability_unavailable");
  const candidate = collectCandidates([generation], slot).find(
    (entry) => entry.contribution.id === operation.contributionId,
  );
  if (!candidate) return panelError("plugin_capability_unsupported");
  const viewJson = JSON.stringify(candidate.view);
  if (viewJson.length > PANEL_VIEW_JSON_MAX_CHARS) return panelError("plugin_capability_too_large");
  try {
    // 展示先复核：视图、标题与动作声明 ID 都来自同一代副本，动作 ID 只用于渲染禁用状态。
    const panel = withTemporaryBinding(
      runtime,
      target,
      {
        contributionId: operation.contributionId,
        pluginId: operation.pluginId,
        viewId: candidate.viewId,
      },
      () => ({
        actionIds: candidate.contribution.actions
          .map((action) => action.id)
          .slice(0, PLUGIN_UI_LIMITS.maxActions),
        contributionId: operation.contributionId,
        pluginId: operation.pluginId,
        slot,
        title: candidate.contribution.title ?? candidate.contribution.id,
        viewJson,
      }),
    );
    // 执行授权是独立的一次显式授权：没有它只展示，不发实例、不启动任何进程。
    const runner =
      candidate.runner && runnerPanels && !operation.displayOnly
        ? runnerPanels.open({
            attachmentId: target.attachmentId,
            contribution: candidate.contribution,
            pluginId: operation.pluginId,
            runtime,
            scope: target.scope,
            sessionId: target.sessionId,
            // 动作输入控件取自同一份声明快照：invoke 不能自带更宽的字段集。
            view: candidate.view,
            workspaceKey: target.workspaceKey,
          })
        : undefined;
    let coldHistoryAvailable = false;
    if (
      coldHistoryEnabled &&
      slot === DEFAULT_NATIVE_PLUGIN_PANEL_SLOT &&
      candidate.contribution.capabilities.includes("session.read")
    ) {
      try {
        const binding = runtime.issueBinding({
          attachmentId: target.attachmentId,
          contributionId: operation.contributionId,
          pluginId: operation.pluginId,
          scope: target.scope,
          target: { family: "capability", id: "session.read", version: 1 },
        });
        try {
          runtime.authority.authorize(binding, target.scope);
          coldHistoryAvailable = binding.viewId === candidate.viewId;
        } finally {
          runtime.authority.releaseBinding(binding.bindingId);
        }
      } catch {
        // 冷读授权独立于面板展示，读取不可用时保留声明视图。
      }
    }
    return {
      result: {
        panel: {
          ...panel,
          ...(runner?.status === "opened" ? { runner: runner.block } : {}),
          ...(coldHistoryAvailable ? { coldHistoryAvailable: true as const } : {}),
        },
        status: "opened",
      },
      status: "ok",
    };
  } catch (error) {
    return panelError(panelErrorCode(error));
  }
}

/** 信封校验：工作区、连接代次、实际附件与规范 key 必须逐项对上，否则不进入任何操作。 */
function resolveEnvelope(
  runtime: NativePluginRuntimeAuthority,
  request: ParsedPanelRequest,
):
  | { status: "ok"; envelope: PanelEnvelope }
  | { status: "error"; code: NativePluginPanelErrorCode } {
  // 本机 Host 只服务本机授权：远端 workspace 不登记附件，也不借用本机面板。
  if (isUnsupportedNativePluginScope(request.workspace)) {
    return { code: "plugin_capability_unsupported", status: "error" };
  }
  const canonicalWorkspaceKey = workspaceKey(
    request.workspace.workspaceIdentity,
    request.workspace.workspacePath,
  );
  // 载荷里的 key 只是选择器：与 CLI 推导的规范身份不一致说明调用方在说另一个目标。
  if (request.workspace.workspaceKey !== canonicalWorkspaceKey) {
    return { code: "plugin_capability_invalid", status: "error" };
  }
  const attachmentId = attachmentIdFor(request.attachmentId, request.workspace);
  // Host 为该实际连接分配的代次：旧连接迟到的请求不交付旧快照，也不能驱动别人的实例。
  if (
    runtime.clientAttachments.readConnectionGeneration(attachmentId) !==
    request.connectionGeneration
  ) {
    return { code: "plugin_capability_detached", status: "error" };
  }
  const attachment = runtime.authority.readAttachment(attachmentId);
  if (
    !attachment ||
    attachment.hostId !== runtime.hostId ||
    attachment.attachmentId !== attachmentId ||
    attachment.workspaceKey !== canonicalWorkspaceKey
  ) {
    return { code: "plugin_capability_detached", status: "error" };
  }
  const scope: NativePluginScope = {
    kind: "session",
    sessionId: request.sessionId,
    workspaceKey: canonicalWorkspaceKey,
  };
  return {
    envelope: {
      attachment,
      target: {
        attachmentId,
        scope,
        sessionId: request.sessionId,
        workspaceKey: canonicalWorkspaceKey,
      },
    },
    status: "ok",
  };
}

/**
 * 无活会话的只读展示：先用两个事实确认归属，再在本次请求的作用域里产出静态快照。
 *
 * 顺序是硬约束：解析（异步、只读）→ 附件复核（同步）→ 取得请求内只读作用域（同步）→
 * 逐贡献签发临时绑定并复核后归还（同步）→ 归还作用域。取得作用域后不再把执行权交回事件
 * 循环，因此不会与真实会话登记交错；解析失败、作用域已被活会话占据、附件换代一律按
 * `detached` 结束，不交付快照，也不确认会话是否存在。
 */
async function serveStoredSessionPanel(input: {
  attachment: NativePluginClientAttachment;
  coldHistoryEnabled: boolean;
  operation: PanelViewOperation;
  resolveStoredSession: NativePluginStoredSessionResolver | undefined;
  runtime: NativePluginRuntimeAuthority;
  slot: ZCodeNativePluginPanelSlot;
  target: PanelTarget;
}): Promise<NativePluginPanelOutcome> {
  const { attachment, operation, resolveStoredSession, runtime, slot, target } = input;
  // 展开区块按附件、会话作用域与租约逐条裁决：没有活会话租约就不交付，且不启动归属证明。
  if (slot === CAPSULE_SECTION_SLOT) return panelError("plugin_capability_detached");
  // 没接解析器时保持既有行为：没有活会话就没有面板。
  if (!resolveStoredSession) return panelError("plugin_capability_detached");
  let verified = false;
  try {
    const resolution = await resolveStoredSession({
      sessionId: target.sessionId,
      workspaceKey: target.workspaceKey,
    });
    verified =
      resolution.status === "verified" &&
      resolution.scope.sessionId === target.sessionId &&
      resolution.scope.workspaceKey === target.workspaceKey;
  } catch {
    // 读失败不当成「没有历史」，也不向客户端透露内部细节。
    return panelError("plugin_capability_unavailable");
  }
  if (!verified) return panelError("plugin_capability_detached");
  // 解析期间的换连接或关端口：不交付旧快照。
  if (runtime.authority.readAttachment(target.attachmentId) !== attachment) {
    return panelError("plugin_capability_detached");
  }
  const served = runtime.withStoredSessionReadScope(
    { sessionId: target.sessionId, workspaceKey: target.workspaceKey },
    (): NativePluginPanelOutcome => {
      const assembled = runtime.listAssembledContributions(target.workspaceKey);
      return operation.kind === "list"
        ? listPanels(runtime, target, assembled, slot)
        : openPanel(
            runtime,
            undefined,
            target,
            assembled,
            slot,
            operation,
            input.coldHistoryEnabled,
          );
    },
  );
  // 解析期间已经有活会话（或 Host 正在退出）：让客户下次按活会话路径重读。
  return served ?? panelError("plugin_capability_detached");
}

/**
 * 观察是否仍然成立：复核附件、连接代次、会话租约以及当前安装与授权代次。
 *
 * 这里只用观察时冻结的身份与 ID 重读当前事实，不另存一份状态：附件换成新的物理连接、
 * 连接代次前进、会话租约换代（会话重载）、装配或授权代次换代都会让旧快照失效。
 */
function isPanelObservationCurrent(
  runtime: NativePluginRuntimeAuthority,
  view: NativePluginPanelObservationView,
): boolean {
  const attachment = runtime.authority.readAttachment(view.attachmentId);
  if (!attachment || attachment.workspaceKey !== view.workspaceKey) return false;
  if (
    runtime.clientAttachments.readConnectionGeneration(view.attachmentId) !==
    view.connectionGeneration
  ) {
    return false;
  }
  const lease = runtime.authority.readLease({
    kind: "session",
    sessionId: view.sessionId,
    workspaceKey: view.workspaceKey,
  });
  if (lease?.leaseId !== view.leaseId) return false;
  // 管理进程与会话进程共享授权库存，管理进程落盘时不会触发这里的生命周期监听。
  const descriptor = runtime.read({
    attachmentWorkspaceKey: view.workspaceKey,
    pluginId: view.pluginId,
    target: PANEL_TARGET,
    workspaceKey: view.workspaceKey,
  });
  return descriptor?.granted === true && descriptor.viewId === view.viewId &&
    descriptor.epoch === view.grantEpoch;
}

/**
 * 失效观察的 CLI 侧入口（`observe` / `await`）。
 *
 * 顺序与 `open` 一致且不另立授权：等装配稳定 → 复核附件与活会话租约 → 在已装配代次里解析
 * 该贡献确实声明了此扩展点 → 临时绑定复核 `session.panel.view`。任一步不成立就不签发水位，
 * 也不隐式创建观察。冷面板（只有存储会话只读作用域）不提供观察：它没有可失效的 owner 租约。
 */
async function servePanelObservation(input: {
  attachment: NativePluginClientAttachment;
  connectionGeneration: number;
  observations: NativePluginPanelObservations;
  operation: PanelObservationOperation;
  runtime: NativePluginRuntimeAuthority;
  target: PanelTarget;
}): Promise<NativePluginPanelOutcome> {
  const { attachment, observations, operation, runtime, target } = input;
  // 归还只退休自己那份观察：卸载、关标签与换代常发生在撤权、会话结束之后，因此不重新裁决
  // 授权、租约或代次；但信封里那次连接的附件仍必须是当前的（换代后旧连接的观察已随附件结算）。
  if (operation.kind === "release") {
    observations.release(operation.watermark, target.attachmentId);
    return { result: { status: "closed" }, status: "ok" };
  }
  const slot = operation.slot ?? DEFAULT_NATIVE_PLUGIN_PANEL_SLOT;
  await runtime.waitForAssembly();
  // 解析期间的换连接或关端口：不为旧连接签发水位。
  if (runtime.authority.readAttachment(target.attachmentId) !== attachment) {
    return panelError("plugin_capability_detached");
  }
  const lease = runtime.authority.readLease(target.scope);
  if (!lease) return panelError("plugin_capability_detached");
  const generation = runtime
    .listAssembledContributions(target.workspaceKey)
    .find((entry) => entry.pluginId === operation.pluginId);
  if (!generation) return panelError("plugin_capability_unavailable");
  const candidate = collectCandidates([generation], slot).find(
    (entry) => entry.contribution.id === operation.contributionId,
  );
  if (!candidate) return panelError("plugin_capability_unsupported");
  let grantEpoch: number;
  try {
    // 只证明展示授权与同一代副本；观察本身不签发可复用绑定，也不启动任何进程。
    grantEpoch = withTemporaryBinding(
      runtime,
      target,
      {
        contributionId: operation.contributionId,
        pluginId: operation.pluginId,
        viewId: candidate.viewId,
      },
      (binding) => binding.epoch,
    );
  } catch (error) {
    return panelError(panelErrorCode(error));
  }
  const view: NativePluginPanelObservationView = {
    attachmentId: target.attachmentId,
    connectionGeneration: input.connectionGeneration,
    contributionId: operation.contributionId,
    grantEpoch,
    leaseId: lease.leaseId,
    pluginId: operation.pluginId,
    sessionId: target.sessionId,
    slot,
    viewId: candidate.viewId,
    workspaceKey: target.workspaceKey,
  };
  if (operation.kind === "await") {
    // 停等只认已存在的水位：不因为一次 `await` 顺便建出一份观察。
    const outcome = await observations.await(operation.watermark, view);
    if (outcome.status === "busy") return panelError("plugin_capability_busy");
    return { result: outcome, status: "ok" };
  }
  const observed = observations.observe(view);
  if (observed.status === "busy") return panelError("plugin_capability_busy");
  if (observed.status === "closed") return panelError("plugin_capability_unavailable");
  return { result: observed, status: "ok" };
}

export function createProtocolNativePluginPanel(
  getRuntime: () => NativePluginRuntimeAuthority | undefined,
  readSessionHistory?: import("./native-plugin-runtime-runner.js").NativePluginSessionHistoryReader,
  readSessionContent?: import("./native-plugin-runtime-runner.js").NativePluginSessionContentReader,
  /** 存储会话只读作用域解析：只决定「无活会话时能不能展示」，不签发执行句柄。 */
  readStoredSession?: NativePluginStoredSessionResolver,
  /** 会话输入端口：声明 `submits: session-input` 的动作从这里提交成一次 V4 `sendText`。 */
  submitSessionInput?: NativePluginPanelSessionInputPort,
  readColdHistory?: (input: {
    runtime: NativePluginRuntimeAuthority;
    target: PanelTarget;
    operation: PanelHistoryOperation;
  }) => Promise<unknown>,
  /** 用户选区读口（`session.selection.read`）：没接时该能力保持不可用。 */
  readSessionSelection?: import("./native-plugin-runtime-runner.js").NativePluginSessionSelectionReader,
  /** 失效观察的有界预算：缺省用共享协议的 `NATIVE_PLUGIN_PANEL_OBSERVATION_LIMITS`。 */
  observationLimits?: Pick<
    NativePluginPanelObservationOptions,
    "holdMs" | "maxPerAttachment" | "scheduleDeadline"
  >,
  /**
   * 选中消息归属证明（`session.message.actions`）：没接时该扩展点不可打开。
   * 实现见 `native-plugin-session-message.ts`，与 3.3/3.4 同一份会话元数据与内容源。
   */
  verifySessionMessage?: NativePluginSessionMessageResolver,
  /**
   * 历史更新通知（3.3 增量切面）：接了才为声明 `session.history.changed` 的会话面板打开订阅；
   * 没接时面板照常展示与执行，只是没有失效通知。
   */
  historyUpdates?: import("./native-plugin-runtime-runner.js").NativePluginHistoryUpdatesPort,
  /**
   * 选中工具调用归属证明（`session.tool.detail`）：没接时该扩展点不可打开。
   * 实现见 `native-plugin-session-tool.ts`，复用消息操作栏的归属证明与工具元数据投影。
   */
  verifySessionTool?: NativePluginSessionToolResolver,
) {
  /** 本进程的 runner 面板实例（有界、单所有者）；生命周期挂钩按需注册到运行时 owner。 */
  const runnerPanels = new NativePluginPanelRunnerInstances(
    undefined,
    readSessionHistory,
    readSessionContent,
    submitSessionInput,
    readSessionSelection,
    historyUpdates,
  );
  /**
   * 快照失效观察：每视图一份、每水位一个挂起窗口，随附件/会话/撤权/dispose 结算。
   * 生命周期监听只在存在观察时挂上，没有观察时不占一份注册。
   */
  const observations = new NativePluginPanelObservations({
    isCurrent: (view) => {
      const runtime = getRuntime();
      return runtime ? isPanelObservationCurrent(runtime, view) : false;
    },
    onLifecycle: (listener) => getRuntime()?.onClose(listener) ?? (() => {}),
    ...observationLimits,
  });

  return {
    async request(raw: unknown): Promise<NativePluginPanelOutcome> {
      const request = parsePanelRequest(raw);
      if (!request) return panelError("plugin_capability_invalid");
      const runtime = getRuntime();
      if (!runtime) return panelError("plugin_capability_unavailable");
      const resolved = resolveEnvelope(runtime, request);
      if (resolved.status === "error") return panelError(resolved.code);
      const { attachment, target } = resolved.envelope;

      // 选中资源选择器：消息操作栏冻结 `messageId`，工具附页另外冻结 `toolCallId`。
      // 证明只由 Host 注入的读口完成（插件侧没有入口）；缺读口、证明失败或读失败都不交付快照，
      // 也不降级成"不限消息/不限工具"。
      const selected =
        request.operation.kind === "open" || request.operation.kind === "observe"
          ? {
              messageId: request.operation.messageId,
              toolCallId: request.operation.toolCallId,
            }
          : { messageId: undefined, toolCallId: undefined };
      const { messageId, toolCallId } = selected;
      if (toolCallId !== undefined) {
        // 严格帧已保证工具附页同时带消息身份；这里只做一次复合证明。
        if (!verifySessionTool || messageId === undefined) {
          return panelError("plugin_capability_unavailable");
        }
        let resolution: Awaited<ReturnType<NativePluginSessionToolResolver>>;
        try {
          resolution = await verifySessionTool({
            messageId,
            sessionId: target.sessionId,
            toolCallId,
            workspaceKey: target.workspaceKey,
          });
        } catch {
          // 读不到不等于"没有这次调用"：不交付快照，也不把 IO 细节透给客户端。
          return panelError("plugin_capability_unavailable");
        }
        if (
          resolution.status !== "verified" ||
          resolution.messageId !== messageId ||
          resolution.toolCallId !== toolCallId
        ) {
          return panelError("plugin_capability_target_unverified");
        }
        // 证明期间换了连接或关端口：旧连接的快照不交付。
        if (runtime.authority.readAttachment(target.attachmentId) !== attachment) {
          return panelError("plugin_capability_detached");
        }
      } else if (messageId !== undefined) {
        if (!verifySessionMessage) return panelError("plugin_capability_unavailable");
        let resolution: Awaited<ReturnType<NativePluginSessionMessageResolver>>;
        try {
          resolution = await verifySessionMessage({
            messageId,
            sessionId: target.sessionId,
            workspaceKey: target.workspaceKey,
          });
        } catch {
          // 读不到不等于"没有这条消息"：不交付快照，也不把 IO 细节透给客户端。
          return panelError("plugin_capability_unavailable");
        }
        if (resolution.status !== "verified" || resolution.messageId !== messageId) {
          return panelError("plugin_capability_target_unverified");
        }
        // 证明期间换了连接或关端口：旧连接的快照不交付。
        if (runtime.authority.readAttachment(target.attachmentId) !== attachment) {
          return panelError("plugin_capability_detached");
        }
      }

      if (request.operation.kind === "invoke" || request.operation.kind === "close") {
        // 执行与关闭不要求会话仍持有租约：绑定复核给出真实原因，关闭在会话结束后仍要能回收。
        const owner = {
          attachmentId: target.attachmentId,
          runtime,
          sessionId: target.sessionId,
          workspaceKey: target.workspaceKey,
        };
        if (request.operation.kind === "close") {
          const closed = runnerPanels.close({
            ...owner,
            instanceId: request.operation.instanceId,
          });
          // 未知实例与「别人的实例」回答同一个错误码：不确认句柄归属。
          if (closed.status === "detached") return panelError("plugin_capability_detached");
          return { result: { status: "closed" }, status: "ok" };
        }
        const invoked = await runnerPanels.invoke({
          ...owner,
          ...(request.operation.input ? { input: request.operation.input } : {}),
          actionId: request.operation.actionId,
          commandId: request.operation.commandId,
          instanceId: request.operation.instanceId,
        });
        if (invoked.status === "detached") return panelError("plugin_capability_detached");
        return { result: invoked, status: "ok" };
      }

      // 失效观察：与 list/open 同一份信封；`release` 只按信封的附件归还，其余两个操作额外复核
      // 贡献与展示授权。
      if (
        request.operation.kind === "observe" ||
        request.operation.kind === "await" ||
        request.operation.kind === "release"
      ) {
        return await servePanelObservation({
          attachment,
          connectionGeneration: request.connectionGeneration,
          observations,
          operation: request.operation,
          runtime,
          target,
        });
      }

      if (request.operation.kind === "readHistory") {
        if (!readColdHistory) return panelError("plugin_capability_unavailable");
        const operation = request.operation;
        // 冷读只接受真实面板的贡献引用，不能借同插件的其他扩展点取得历史授权。
        await runtime.waitForAssembly();
        if (runtime.authority.readAttachment(target.attachmentId) !== attachment) {
          return panelError("plugin_capability_detached");
        }
        const candidates = collectCandidates(
          runtime.listAssembledContributions(target.workspaceKey),
          DEFAULT_NATIVE_PLUGIN_PANEL_SLOT,
        );
        if (
          !candidates.some(
            ({ pluginId, contribution }) =>
              pluginId === operation.pluginId && contribution.id === operation.contributionId,
          )
        ) {
          return panelError("plugin_capability_unsupported");
        }
        try {
          const result = zcodeNativePluginHistoryResultSchema.safeParse(
            await readColdHistory({ runtime, target, operation }),
          );
          if (!result.success) return panelError("plugin_capability_unavailable");
          return { status: "ok", result: { status: "history", history: result.data } };
        } catch (error) {
          return panelError(
            error instanceof NativePluginColdSessionHistoryError
              ? error.code
              : panelErrorCode(error),
          );
        }
      }

      // 展示路径：扩展点来自请求选择器，缺省仍是 `session.panel`（旧调用方不发该字段）。
      const slot = request.operation.slot ?? DEFAULT_NATIVE_PLUGIN_PANEL_SLOT;
      // 有活会话时用 owner 租约；没有时只提供已证明归属的存储会话只读快照。
      const lease = runtime.authority.readLease(target.scope);
      if (request.operation.kind === "list") {
        // 插件可能在会话打开后才安装，冷会话也可能从未排队装配。按已认证工作区刷新声明。
        await runtime.prepare({
          workspaceKey: target.workspaceKey,
          workspacePath: request.workspace.workspacePath,
        });
      } else {
        await runtime.waitForAssembly();
      }
      if (!lease) {
        return await serveStoredSessionPanel({
          attachment,
          coldHistoryEnabled: Boolean(readColdHistory),
          operation: request.operation,
          resolveStoredSession: readStoredSession,
          runtime,
          slot,
          target,
        });
      }
      if (
        runtime.authority.readAttachment(target.attachmentId) !== attachment ||
        runtime.authority.readLease(target.scope) !== lease
      ) {
        return panelError("plugin_capability_detached");
      }
      const assembled = runtime.listAssembledContributions(target.workspaceKey);
      return request.operation.kind === "list"
        ? listPanels(runtime, target, assembled, slot)
        : openPanel(runtime, runnerPanels, target, assembled, slot, request.operation);
    },
    /**
     * 选择票据的实例读取口：与面板控制共用同一份 runner 注册表，不另建实例状态。
     * 没有打开过任何面板时注册表为空，读不到。
     */
    readSelectionInstance(
      input: NativePluginPanelSelectionInstanceInput,
    ): NativePluginPanelSelectionInstance | undefined {
      return runnerPanels.readSelectionInstance(input);
    },
    /** 端口关闭：把全部挂起的停等结算为 `closed`，不写帧，也不等客户端。 */
    dispose(): void {
      observations.dispose();
    },
  };
}
