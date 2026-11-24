import { randomUUID } from "node:crypto";
import {
  PLUGIN_UI_CONTRACT_VERSION,
  PLUGIN_UI_LIMITS,
  PLUGIN_UI_RUNNER_PANEL_ACTION_CONTRACT,
  PLUGIN_UI_SESSION_CONTENT_CAPABILITY_IDS,
  PLUGIN_UI_SESSION_PANEL_RUN_CAPABILITY,
  collectPluginUiComposerContextActions,
  type PluginUiActionDeclaration,
  type PluginUiContribution,
  type PluginUiFieldType,
  type PluginUiNode,
} from "@picode/contracts";
import type {
  NativePluginBinding,
  NativePluginGrantTarget,
  NativePluginScope,
} from "@picode/pi-host";
import {
  NATIVE_PLUGIN_PANEL_RUNNER_INSTANCE_LIMIT,
  type ZCodeNativePluginPanelResult,
} from "@picode/shared";
import type { CommandAck } from "@picode/shared/picode-protocol-v4";
import type { NativePluginPanelErrorCode } from "./native-plugin-panel.js";
import {
  NATIVE_PLUGIN_PANEL_INPUT_CODES,
  collectNativePluginPanelInputRoutes,
  nativePluginPanelSessionInputOutcome,
  resolveNativePluginPanelInputText,
  type NativePluginPanelInputCode,
  type NativePluginPanelInputRoute,
  type NativePluginPanelSessionInputPort,
} from "./native-plugin-panel-input.js";
import type {
  NativePluginRuntimeAuthority,
  NativePluginRuntimeCloseEvent,
} from "./native-plugin-runtime-authority.js";
import {
  SESSION_HISTORY_CAPABILITY,
  SESSION_HISTORY_CHANGED_EVENT,
  SESSION_SELECTION_CAPABILITY,
  createNativePluginRuntimeUiRunner,
  type NativePluginHistoryUpdateLease,
  type NativePluginHistoryUpdatesPort,
  type NativePluginRuntimeUiRunner,
  type NativePluginSessionContentReader,
  type NativePluginSessionHistoryReader,
  type NativePluginSessionSelectionReader,
} from "./native-plugin-runtime-runner.js";

/**
 * 声明 `runner` 的原生会话面板：生产派发（task 1.4 的 CLI 切片）。
 *
 * 展示与执行是两个能力：
 * - `session.panel.view` 只授权展示声明快照（`native-plugin-panel.ts`），不读会话内容；
 * - `session.panel.run` 单独授权执行该贡献声明的 runner 入口。
 *
 * 读授权再按操作拆分：动作 `requires` 里的每个读能力（`session.read` 与六个内容读）各签发
 * 一份目标恰为该能力 ID 的绑定；未声明、未授予或没有读口的能力只禁用需要它的动作。
 *
 * 身份全部在打开时冻结：Host 从真实附件与活动会话租约签发视图/执行/读绑定，绑定里带着
 * 安装副本（`viewId`/`installIdentity`/`installDigest`）、附件代次、owner 租约与授权代次；
 * 面板实例 ID 只是宿主自己发的不透明句柄。插件请求里没有这些字段，也不能补或覆盖：
 * invoke/close 只带实例 ID、`commandId`、声明的动作 ID 与该动作自己表单声明的控件取值。
 *
 * ```text
 * open（展示复核通过后）
 *   → 签发视图绑定 + 执行绑定（执行授权未授予时只展示，不发实例）
 *   → 按动作 requires 逐个签发读绑定（各自独立，不互相隐含）
 *   → 实例只登记 Host 句柄与这些绑定；进程不启动
 * invoke
 *   → 归属校验（附件 + 工作区 + 会话）→ commandId 去重 → 声明/输入控件/授权复核 → 惰性 spawn
 *   → 子进程 hostRead 按能力取本实例的对应读绑定（延迟到读口）
 *   → 只交付结构化终态与稳定错误码，不回传子进程输出或私有诊断
 * close / 附件 detach / 会话租约归还 / Host dispose
 *   → 摘除实例、归还全部读绑定、停止 runner（幂等、有界）
 * ```
 */

/**
 * 有界实例与命令：
 * - 实例数有上限，达到上限后只展示面板（不提供执行句柄），不淘汰别人正在用的实例；
 * - runner 动作的已跟踪命令数有上限，达到上限后新 `commandId` 直接失败，**不**淘汰旧终态——
 *   否则被淘汰过的 `commandId` 会重新变成「没见过」，重复 ID 就能重跑；
 * - 会话输入的回执窗口按同一上限滚动续期：已结算回执按提交顺序退休，在途回执始终 pin 住，
 *   窗口外的重复 `commandId` 由会话 `CommandInbox` 的既有幂等边界裁决；
 * - 在途命令数有上限，超出时明确失败，不排队堆积。
 */
export const NATIVE_PLUGIN_PANEL_RUNNER_LIMITS = {
  // 实例预算是整端共享的：客户端按同一个数字给自己的自动挂载（胶囊展开区块）留出余量。
  maxInstances: NATIVE_PLUGIN_PANEL_RUNNER_INSTANCE_LIMIT,
  maxPendingCommands: 4,
  maxTrackedCommands: 64,
} as const;

export type NativePluginPanelRunnerLimits = {
  [Key in keyof typeof NATIVE_PLUGIN_PANEL_RUNNER_LIMITS]: number;
};

/**
 * 面板在用期间保留一个热 runner：连续点击不重复 spawn，空闲后自动回收（仍然有界）。
 * 关闭、换代与进程退出仍走显式 teardown，不等空闲回收。
 */
const PANEL_RUNNER_IDLE_STOP_MS = 10_000;

/** 展示授权：与会话面板静态路径同一能力（本文件不引用 `native-plugin-panel.ts` 的常量值，避免循环）。 */
const VIEW_TARGET: NativePluginGrantTarget = {
  family: "capability",
  id: "session.panel.view",
  version: PLUGIN_UI_CONTRACT_VERSION,
};
/** 执行授权：只扩「能否执行声明的入口」，不附带任何 Host 数据访问。 */
const RUN_TARGET: NativePluginGrantTarget = {
  family: "capability",
  id: PLUGIN_UI_SESSION_PANEL_RUN_CAPABILITY,
  version: PLUGIN_UI_CONTRACT_VERSION,
};

/** 公开契约自带的写授权集合；其它 `requires` 只允许是已发布的读授权。 */
const BASE_PANEL_RUN_REQUIREMENTS: ReadonlySet<string> = new Set(
  PLUGIN_UI_RUNNER_PANEL_ACTION_CONTRACT.requires,
);
/** 六个内容读授权：各自独立一份绑定，`session.read` 不隐含任何一项。 */
const CONTENT_READ_CAPABILITIES: ReadonlySet<string> = new Set(
  PLUGIN_UI_SESSION_CONTENT_CAPABILITY_IDS,
);

/**
 * 打开成功的执行句柄：实例 ID 由 Host 签发，`enabledActionIds` 是可显式触发的动作。
 * 形状直接取自共享协议 `opened.panel.runner`，不在这里另立一套。
 */
export type NativePluginPanelRunnerBlock = NonNullable<
  Extract<ZCodeNativePluginPanelResult, { status: "opened" }>["panel"]["runner"]
>;

/**
 * 结构化回执：共享协议 `invoked` 结果的正文（`status` 由外层联合提供）。
 *
 * 终态只有 `ok` / `error` / `rejected` 三值：`ok` 已提交，`error` 已越过 Host 边界后执行失败，
 * `rejected` 未越过 Host 的授权或校验边界。回执不含子进程输出、诊断或本地私有信息。
 */
export type NativePluginPanelReceipt = Omit<
  Extract<ZCodeNativePluginPanelResult, { status: "invoked" }>,
  "status"
>;

/**
 * 派发边界上的拒绝码：Host 自己的稳定码，不承载插件或子进程自报的内容。
 * 其余拒绝沿用授权/安装复核的 `plugin_capability_*` 码。
 */
export type NativePluginPanelRejectionCode =
  | "plugin_panel_action_not_enabled"
  | "plugin_panel_busy"
  | "plugin_panel_command_limit"
  | "plugin_panel_input_invalid"
  | "plugin_panel_input_not_accepted";

/** 回执里允许出现的稳定码：面板边界码、面板错误码、会话输入码或 runner 的宿主执行码。 */
type NativePluginPanelReceiptCode =
  | NativePluginPanelErrorCode
  | (typeof NATIVE_PLUGIN_PANEL_INPUT_CODES)[keyof typeof NATIVE_PLUGIN_PANEL_INPUT_CODES]
  | `plugin_runner_${string}`;

export type NativePluginPanelRunnerOpenOutcome =
  /** 展示与执行授权都通过：返回本次实例与可触发动作。 */
  | { status: "opened"; block: NativePluginPanelRunnerBlock }
  /** 执行授权未授予、实例额度已满或没有合规动作：只展示，不提供执行句柄。 */
  | { status: "unavailable" };

export type NativePluginPanelRunnerInvokeOutcome =
  | ({ status: "invoked" } & NativePluginPanelReceipt)
  /** 实例不存在或不属于本次附件/工作区/会话：不确认别人的实例是否存在。 */
  | { status: "detached" };

export type NativePluginPanelRunnerCloseOutcome = { status: "closed" } | { status: "detached" };

/** 实例归属：由信封派生，调用方无法在请求里自带这些字段。 */
interface PanelOwner {
  runtime: NativePluginRuntimeAuthority;
  attachmentId: string;
  workspaceKey: string;
  sessionId: string;
}

interface PanelInstance extends PanelOwner {
  instanceId: string;
  pluginId: string;
  contributionId: string;
  scope: NativePluginScope;
  viewBinding: NativePluginBinding;
  runBinding: NativePluginBinding;
  historyBinding?: NativePluginBinding;
  /** 本次实例为 `session.selection.read` 签发的绑定（没有读口或未声明时不存在）。 */
  selectionBinding?: NativePluginBinding;
  /** 本次实例按动作 `requires` 签发的六个内容读绑定：同一能力一份。 */
  contentBindings: ReadonlyMap<string, NativePluginBinding>;
  enabledActionIds: ReadonlySet<string>;
  localActionIds: ReadonlySet<string>;
  /** 打开时冻结的动作控件口径：invoke 的输入只能取这些键。 */
  controls: PanelActionControls;
  /** 打开时冻结的会话输入路由：声明了的动作提交成一次会话输入，不启动 runner。 */
  inputRoutes: ReadonlyMap<string, NativePluginPanelInputRoute>;
  /** runner 动作的已接纳终态或结果：同一 `commandId` 只执行一次。 */
  commands: Map<string, Promise<NativePluginPanelReceipt>>;
  /** 会话输入的近期回执窗口（滚动续期）：已结算的先退休，在途的始终 pin 住。 */
  inputReceipts: Map<string, PanelInputReceipt>;
  pending: number;
  runner?: Promise<NativePluginRuntimeUiRunner>;
  /** 历史更新订阅（声明了 `session.history.changed` 时）：关闭实例时一并释放。 */
  historyLease?: Promise<NativePluginHistoryUpdateLease | undefined>;
  closed: boolean;
}

/**
 * 一份会话输入回执：`done` 之后才能被窗口退休。
 * 窗口只回答「这次手势已结算成什么」，不是第二份 admission 或幂等表。
 */
interface PanelInputReceipt {
  done: boolean;
  receipt: Promise<NativePluginPanelReceipt>;
}

/**
 * 动作必须是目录发布的第一个显式动作契约：写、真实手势、`requires` 包含
 * `session.panel.run`。追加项只能是已发布的读授权（`session.read` 或六个内容读）：
 * 追加写能力、未知能力或去掉手势要求即不合规，不进入可触发集合。
 */
function isPanelRunAction(action: PluginUiActionDeclaration): boolean {
  const contract = PLUGIN_UI_RUNNER_PANEL_ACTION_CONTRACT;
  return (
    action.access === contract.access &&
    action.gesture === contract.gesture &&
    contract.requires.every((capabilityId) => action.requires.includes(capabilityId)) &&
    action.requires.every(
      (capabilityId) =>
        BASE_PANEL_RUN_REQUIREMENTS.has(capabilityId) ||
        capabilityId === SESSION_HISTORY_CAPABILITY ||
        capabilityId === SESSION_SELECTION_CAPABILITY ||
        CONTENT_READ_CAPABILITIES.has(capabilityId),
    )
  );
}

/** 未越过 Host 边界：动作未发布、输入不含该动作的控件、限额已满或绑定失效。 */
function rejected(
  commandId: string,
  code:
    | NativePluginPanelErrorCode
    | NativePluginPanelInputCode
    | NativePluginPanelRejectionCode,
): NativePluginPanelReceipt {
  return { code, commandId, outcome: "rejected" };
}

/** 已交给可执行入口之后失败：只发布宿主稳定码。 */
function errored(commandId: string, code: NativePluginPanelReceiptCode): NativePluginPanelReceipt {
  return { code, commandId, outcome: "error" };
}

/**
 * 回执错误码：只发布宿主自己的稳定码。
 *
 * `plugin_runner_*` 是 pi-host runner 的宿主码；子进程在 `error` 帧里自报的 code 只留在
 * `pluginCode` 供诊断，消息与输出都不进回执。其它错误按面板错误码收口。
 */
function receiptCode(error: unknown): NativePluginPanelReceiptCode {
  const code = (error as { code?: unknown } | undefined)?.code;
  if (typeof code === "string" && code.startsWith("plugin_runner_")) {
    return code as `plugin_runner_${string}`;
  }
  return panelErrorCode(error);
}

/**
 * 一个动作在视图里绑定的表单控件：`字段 ID → 声明类型`（缺省类型按 `text`）。
 * 动作不是任何表单的提交方时没有条目（例如按钮）：这类动作不接受任何载荷。
 */
type PanelActionControls = ReadonlyMap<string, ReadonlyMap<string, PluginUiFieldType>>;

/** 只认视图里 `submitAction` 等于该动作的字段；同一字段重复声明时口径取第一次声明。 */
function collectActionControls(view: PluginUiNode): PanelActionControls {
  const controls = new Map<string, Map<string, PluginUiFieldType>>();
  const visit = (node: PluginUiNode): void => {
    if (node.type === "list") {
      for (const item of node.items) visit(item);
      return;
    }
    if (node.type !== "form") return;
    const fields = controls.get(node.submitAction) ?? new Map<string, PluginUiFieldType>();
    controls.set(node.submitAction, fields);
    for (const field of node.fields) {
      if (!fields.has(field.id)) fields.set(field.id, field.type ?? "text");
    }
  };
  visit(view);
  return controls;
}

function matchesControl(type: PluginUiFieldType, value: unknown): boolean {
  switch (type) {
    case "boolean":
      return typeof value === "boolean";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    default:
      return typeof value === "string";
  }
}

function isScalarRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 输入校验：只接受该动作自己表单声明的控件键与声明类型。别的动作的字段、未知字段与类型
 * 不符一律在派发前拒绝，不把任意键值交给可执行入口；按钮动作带任何载荷都拒绝。
 * 嵌套结构已由共享 schema 挡在帧外，这里只处理归一后的标量。
 */
function inputRejection(
  controls: ReadonlyMap<string, PluginUiFieldType> | undefined,
  input: unknown,
): NativePluginPanelRejectionCode | undefined {
  if (input === undefined) return undefined;
  if (controls === undefined) return "plugin_panel_input_not_accepted";
  if (!isScalarRecord(input)) return "plugin_panel_input_invalid";
  for (const [key, value] of Object.entries(input)) {
    const type = controls.get(key);
    if (type === undefined || !matchesControl(type, value)) return "plugin_panel_input_invalid";
  }
  return undefined;
}

export interface NativePluginPanelRunnerOpenInput extends PanelOwner {
  contribution: PluginUiContribution;
  pluginId: string;
  scope: NativePluginScope;
  /** 该贡献的声明视图：动作的输入控件从这里取，调用方不能自带一份来放宽可接受字段。 */
  view: PluginUiNode;
}

export interface NativePluginPanelRunnerInvokeInput extends PanelOwner {
  instanceId: string;
  commandId: string;
  actionId: string;
  input?: unknown;
}

export interface NativePluginPanelRunnerCloseInput extends PanelOwner {
  instanceId: string;
}

/**
 * 选择票据的面板实例读取口（task 4.6）：拿 Host 派生的附件 id、工作区 key 与实例句柄，
 * 回答当前实例身份。`surface` 由渲染面带出，只为和页面/区块读取口保持同一种形状。
 */
export interface NativePluginPanelSelectionInstanceInput {
  runtime: NativePluginRuntimeAuthority;
  attachmentId: string;
  workspaceKey: string;
  pluginId: string;
  instanceId: string;
  surface: "page" | "section" | "panel";
}

export interface NativePluginPanelSelectionInstance {
  pluginId: string;
  instanceId: string;
  surface: "panel";
  bindingId: string;
  bindingGeneration: number;
}

/**
 * 面板实例注册表：本 CLI 进程内有界、单所有者。
 *
 * 实例只是「已冻结的绑定 + 惰性 runner + 已接纳命令」。撤销、重装、附件换代或租约轮换后
 * `verifyBinding` 失败，实例随即可被安全关闭；关闭路径全部幂等，先摘除再异步回收进程。
 */
export class NativePluginPanelRunnerInstances {
  private readonly instances = new Map<string, PanelInstance>();
  private readonly limits: NativePluginPanelRunnerLimits;
  private readonly disposals = new Set<Promise<void>>();
  private hooked?: { runtime: NativePluginRuntimeAuthority; unsubscribe: () => void };
  private disposing?: Promise<void>;

  /** 上限只作为构造参数暴露给测试；生产路径用发布的默认值。 */
  constructor(
    limits: NativePluginPanelRunnerLimits = NATIVE_PLUGIN_PANEL_RUNNER_LIMITS,
    private readonly readSessionHistory?: NativePluginSessionHistoryReader,
    private readonly readSessionContent?: NativePluginSessionContentReader,
    /** 会话输入端口：没接时不把声明成会话输入的动作降级成 runner 调用。 */
    private readonly submitSessionInput?: NativePluginPanelSessionInputPort,
    /** 用户选区读口（`session.selection.read`）：没接时该能力保持不可用。 */
    private readonly readSessionSelection?: NativePluginSessionSelectionReader,
    /**
     * 历史更新通知（3.3 增量切面）：没接时面板照常工作，只是没有 `session.history.changed`。
     * 订阅的序号空间与授权都在 owner 侧，这里只转交绑定与 runner 租约。
     */
    private readonly historyUpdates?: NativePluginHistoryUpdatesPort,
  ) {
    this.limits = limits;
  }

  /**
   * 打开一个可执行面板：先签发展示绑定，再签发执行绑定。
   *
   * 执行授权缺失（未授予、目标不受支持、贡献未声明该能力）时只展示：归还展示绑定并回答
   * `unavailable`，不把「没有执行授权」变成打不开面板。实例额度满时同样只展示，不淘汰别人
   * 正在用的实例，也不因为额度泄露别人的实例信息。
   */
  open(input: NativePluginPanelRunnerOpenInput): NativePluginPanelRunnerOpenOutcome {
    this.hook(input.runtime);
    // 同一附件、会话与贡献重复打开收口到同一个实例：重新打开面板不额外占额度，
    // 也不会因为撤销/换代之外的重复展示拿不到句柄。
    const existing = this.findExisting(input);
    if (existing) {
      try {
        this.authorize(existing);
        return {
          block: {
            enabledActionIds: [...existing.enabledActionIds],
            instanceId: existing.instanceId,
          },
          status: "opened",
        };
      } catch {
        // 冻结的绑定已经换代或撤权：先安全摘除，再按当前授权重新签发。
        this.teardown(existing);
      }
    }
    if (this.instances.size >= this.limits.maxInstances) {
      return { status: "unavailable" };
    }
    // 本地动作 ID 不具有 Host 路由，即使同 ID 还被普通按钮或会话输入引用。
    const { localActions } = collectPluginUiComposerContextActions(input.view);
    const localActionIds = new Set(localActions.keys());
    const candidates = input.contribution.actions.filter(
      (action) => !localActionIds.has(action.id) && isPanelRunAction(action),
    );
    if (candidates.length === 0) return { status: "unavailable" };
    // 动作声明的每个读能力都单独签发：没有 `grants` 数组，也没有一次覆盖多项的授权。
    const requiredReads = new Set<string>();
    for (const action of candidates) {
      for (const capabilityId of action.requires) {
        if (!BASE_PANEL_RUN_REQUIREMENTS.has(capabilityId)) requiredReads.add(capabilityId);
      }
    }
    // 声明订阅 `session.history.changed` 也要那份 `session.read` 绑定：事件只回答「变过」，
    // 重新查询仍走既有读口，因此展示与失效通知共用一个能力。
    const historySubscriptionDeclared =
      input.contribution.slot === "session.panel" &&
      input.contribution.subscriptions.includes(SESSION_HISTORY_CHANGED_EVENT);
    if (historySubscriptionDeclared) requiredReads.add(SESSION_HISTORY_CAPABILITY);
    const viewBinding = input.runtime.issueBinding({
      attachmentId: input.attachmentId,
      contributionId: input.contribution.id,
      pluginId: input.pluginId,
      scope: input.scope,
      target: VIEW_TARGET,
    });
    let runBinding: NativePluginBinding;
    try {
      runBinding = input.runtime.issueBinding({
        attachmentId: input.attachmentId,
        contributionId: input.contribution.id,
        pluginId: input.pluginId,
        scope: input.scope,
        target: RUN_TARGET,
      });
    } catch {
      // 没有执行授权（或目标不支持）：展示照旧，归还刚签发的展示绑定，不留半套句柄。
      input.runtime.authority.releaseBinding(viewBinding.bindingId);
      return { status: "unavailable" };
    }
    const issuedReads = new Map<string, NativePluginBinding>();
    /** 未声明、未授予或安装代次不符：只让需要它的动作不可触发，不影响展示与其它动作。 */
    const issueRead = (capabilityId: string): void => {
      try {
        issuedReads.set(
          capabilityId,
          input.runtime.issueBinding({
            attachmentId: input.attachmentId,
            contributionId: input.contribution.id,
            pluginId: input.pluginId,
            scope: input.scope,
            target: {
              family: "capability",
              id: capabilityId,
              version: PLUGIN_UI_CONTRACT_VERSION,
            },
          }),
        );
      } catch {
        // 与「未授权」同一处理：该读能力保持不可用，不把它降级成别的读口。
      }
    };
    // 没有对应读口时不签发也不启用：缺读口与未授权同义。
    if (this.readSessionHistory && requiredReads.has(SESSION_HISTORY_CAPABILITY)) {
      issueRead(SESSION_HISTORY_CAPABILITY);
    }
    if (this.readSessionSelection && requiredReads.has(SESSION_SELECTION_CAPABILITY)) {
      issueRead(SESSION_SELECTION_CAPABILITY);
    }
    if (this.readSessionContent) {
      for (const capabilityId of PLUGIN_UI_SESSION_CONTENT_CAPABILITY_IDS) {
        if (requiredReads.has(capabilityId)) issueRead(capabilityId);
      }
    }
    const enabledActionIds = candidates
      .filter((action) =>
        action.requires.every(
          (capabilityId) =>
            BASE_PANEL_RUN_REQUIREMENTS.has(capabilityId) || issuedReads.has(capabilityId),
        ),
      )
      .map((action) => action.id)
      .slice(0, PLUGIN_UI_LIMITS.maxActions);
    if (enabledActionIds.length === 0) {
      input.runtime.authority.releaseBinding(viewBinding.bindingId);
      input.runtime.authority.releaseBinding(runBinding.bindingId);
      for (const binding of issuedReads.values()) {
        input.runtime.authority.releaseBinding(binding.bindingId);
      }
      return { status: "unavailable" };
    }
    const contentBindings = new Map<string, NativePluginBinding>();
    for (const capabilityId of PLUGIN_UI_SESSION_CONTENT_CAPABILITY_IDS) {
      const binding = issuedReads.get(capabilityId);
      if (binding) contentBindings.set(capabilityId, binding);
    }
    const instance: PanelInstance = {
      attachmentId: input.attachmentId,
      closed: false,
      commands: new Map(),
      contentBindings,
      contributionId: input.contribution.id,
      controls: collectActionControls(input.view),
      enabledActionIds: new Set(enabledActionIds),
      historyBinding: issuedReads.get(SESSION_HISTORY_CAPABILITY),
      selectionBinding: issuedReads.get(SESSION_SELECTION_CAPABILITY),
      inputReceipts: new Map(),
      inputRoutes: collectNativePluginPanelInputRoutes(input.view),
      instanceId: randomUUID(),
      localActionIds,
      pending: 0,
      pluginId: input.pluginId,
      runBinding,
      runtime: input.runtime,
      scope: input.scope,
      sessionId: input.sessionId,
      viewBinding,
      workspaceKey: input.workspaceKey,
    };
    this.instances.set(instance.instanceId, instance);
    if (this.historyUpdates && historySubscriptionDeclared && instance.historyBinding) {
      // 插件声明了历史失效订阅：打开面板即按需启动 runner 并挂上租约（与设置区块同一口径）。
      // 启动或订阅失败只关闭这条通道，不影响面板展示与动作调用。
      void this.ensureRunner(instance).catch(() => undefined);
    }
    return {
      block: { enabledActionIds: [...enabledActionIds], instanceId: instance.instanceId },
      status: "opened",
    };
  }

  /**
   * 执行一次已声明动作。
   *
   * 顺序是硬约束：归属 → 声明路由 → `commandId` 去重 → 命令/在途限额 → 声明、输入控件与授权复核
   * →（声明为会话输入 ? 提交一次会话输入 : 惰性启动 runner）。runner 路径在结果与失败交付前
   * 再复核一次绑定；会话输入一旦越过边界就以真实接纳结果收口。相同 `commandId` 只执行或只
   * 写入一次，重复请求拿到同一份终态；未越过边界的调用不会启动子进程。
   */
  async invoke(input: NativePluginPanelRunnerInvokeInput): Promise<NativePluginPanelRunnerInvokeOutcome> {
    const instance = this.find(input);
    if (!instance) return { status: "detached" };
    // 本地动作在选路和重放前拒绝，避免复用 commandId 时误交付其它动作的回执。
    if (instance.localActionIds.has(input.actionId)) {
      return { status: "invoked", ...rejected(input.commandId, "plugin_panel_action_not_enabled") };
    }
    // 声明成会话输入的连接点不启动 runner，也不占用 runner 的已跟踪命令额度。
    const route = instance.inputRoutes.get(input.actionId);
    if (route) return this.invokeInput(instance, input, route);
    const known = instance.commands.get(input.commandId);
    if (known) return { status: "invoked", ...(await known) };
    if (instance.commands.size >= this.limits.maxTrackedCommands) {
      return { status: "invoked", ...rejected(input.commandId, "plugin_panel_command_limit") };
    }
    if (instance.pending >= this.limits.maxPendingCommands) {
      return { status: "invoked", ...rejected(input.commandId, "plugin_panel_busy") };
    }
    const rejection = this.admit(instance, input);
    if (rejection) return { status: "invoked", ...rejection };
    instance.pending += 1;
    const receipt = this.run(instance, input).finally(() => {
      instance.pending -= 1;
    });
    // 先登记再等待：并发的同一 `commandId` 只能拿到这一份结果，不会各起一次执行。
    instance.commands.set(input.commandId, receipt);
    return { status: "invoked", ...(await receipt) };
  }

  /**
   * 一次会话输入手势。
   *
   * 输入回执窗口按实例滚动续期：已结算回执按提交顺序退休，在途回执始终 pin 住，因此长驻面板
   * 不会因固定额度永久只读。窗口内的重复 `commandId` 原样回放那一份终态；窗口外的重复 `commandId`
   * 交回会话 `CommandInbox` 的既有幂等边界裁决——面板不为输入另立 admission 或幂等表。
   * 授权与正文校验在退休旧回执之前：未通过的手势不改动窗口，也不触发提交。
   */
  private async invokeInput(
    instance: PanelInstance,
    input: NativePluginPanelRunnerInvokeInput,
    route: NativePluginPanelInputRoute,
  ): Promise<NativePluginPanelRunnerInvokeOutcome> {
    const known = instance.inputReceipts.get(input.commandId);
    if (known) return { status: "invoked", ...(await known.receipt) };
    if (instance.pending >= this.limits.maxPendingCommands) {
      return { status: "invoked", ...rejected(input.commandId, "plugin_panel_busy") };
    }
    const rejection = this.admit(instance, input);
    if (rejection) return { status: "invoked", ...rejection };
    if (instance.inputReceipts.size >= this.limits.maxTrackedCommands) {
      this.renewInputWindow(instance);
      // 窗口全部被在途回执占住时明确失败：不淘汰在途，也不重复提交。
      if (instance.inputReceipts.size >= this.limits.maxTrackedCommands) {
        return { status: "invoked", ...rejected(input.commandId, "plugin_panel_command_limit") };
      }
    }
    instance.pending += 1;
    const committed = this.commitSessionInput(instance, input, route).finally(() => {
      instance.pending -= 1;
    });
    // 先登记再等待：并发的同一 `commandId` 只能拿到这一份回执，不会各提交一次输入。
    const entry: PanelInputReceipt = { done: false, receipt: committed };
    void committed.then(
      () => {
        entry.done = true;
      },
      () => {
        entry.done = true;
      },
    );
    instance.inputReceipts.set(input.commandId, entry);
    return { status: "invoked", ...(await committed) };
  }

  /** 退休已结算的输入回执：只为新手势让出窗口，不碰在途回执，也不重置任何计数。 */
  private renewInputWindow(instance: PanelInstance): void {
    for (const [commandId, entry] of instance.inputReceipts) {
      if (!entry.done) continue;
      instance.inputReceipts.delete(commandId);
      if (instance.inputReceipts.size < this.limits.maxTrackedCommands) return;
    }
  }

  /**
   * 一次已授权的会话输入提交。
   *
   * 正文只取冻结视图声明的来源；目标会话与插件来源取自实例句柄，调用方不能指定或覆盖。命令
   * 走会话自己的 admission 与 `CommandInbox`，同一 `commandId` 只写入一次；回执只有稳定状态
   * 与码，不含会话内容。提交一旦越过边界就以真实接纳结果收口，不因句柄后续失效而改口。
   */
  private async commitSessionInput(
    instance: PanelInstance,
    input: NativePluginPanelRunnerInvokeInput,
    route: NativePluginPanelInputRoute,
  ): Promise<NativePluginPanelReceipt> {
    const resolved = resolveNativePluginPanelInputText(route, input.input);
    if (!resolved.ok) return rejected(input.commandId, resolved.code);
    if (!this.submitSessionInput) {
      return rejected(input.commandId, "plugin_capability_unsupported");
    }
    let ack: CommandAck;
    try {
      ack = await this.submitSessionInput.submitSessionInput({
        commandId: input.commandId,
        sessionId: instance.sessionId,
        source: { contributionId: instance.contributionId, pluginId: instance.pluginId },
        text: resolved.text,
      });
    } catch {
      return errored(input.commandId, NATIVE_PLUGIN_PANEL_INPUT_CODES.failed);
    }
    const outcome = nativePluginPanelSessionInputOutcome(ack);
    if (outcome.status === "accepted") return { commandId: input.commandId, outcome: "ok" };
    return outcome.status === "error"
      ? errored(input.commandId, outcome.code)
      : rejected(input.commandId, outcome.code);
  }

  /**
   * 关闭本次实例：只接受同一附件、工作区与会话的句柄，别的调用方拿到 ID 也关不掉别人的面板
   * （回答与「不存在的实例」完全相同，不确认存在性）。幂等：重复关闭不会重跑任何工作。
   */
  close(input: NativePluginPanelRunnerCloseInput): NativePluginPanelRunnerCloseOutcome {
    const instance = this.find(input);
    if (!instance) return { status: "detached" };
    this.teardown(instance);
    return { status: "closed" };
  }

  /**
   * 选择票据的身份读取口（task 4.6）：只读，不改实例、不签发绑定，也不代替授权。
   *
   * 附件、工作区、运行时 owner 或插件 id 不符时读不到；展示绑定与执行绑定任一失效
   * （撤权、重装、附件换代、会话租约轮换）同样读不到。实例身份取打开时冻结的展示绑定：
   * 票据随后要按同一份绑定与代次复核，能力授权仍由 `verify` 判定。
   */
  readSelectionInstance(
    input: NativePluginPanelSelectionInstanceInput,
  ): NativePluginPanelSelectionInstance | undefined {
    if (input.surface !== "panel") return undefined;
    const instance = this.instances.get(input.instanceId);
    if (!instance || instance.closed) return undefined;
    if (
      instance.runtime !== input.runtime ||
      instance.attachmentId !== input.attachmentId ||
      instance.workspaceKey !== input.workspaceKey ||
      instance.pluginId !== input.pluginId
    ) {
      return undefined;
    }
    try {
      this.authorize(instance);
    } catch {
      return undefined;
    }
    return {
      bindingGeneration: instance.viewBinding.generation,
      bindingId: instance.viewBinding.bindingId,
      instanceId: instance.instanceId,
      pluginId: instance.pluginId,
      surface: "panel",
    };
  }

  /** 进程退出：停止全部 runner 并等待回收，幂等。 */
  dispose(): Promise<void> {
    if (this.disposing) return this.disposing;
    this.disposing = (async () => {
      this.hooked?.unsubscribe();
      this.hooked = undefined;
      for (const instance of [...this.instances.values()]) this.teardown(instance);
      // 回收是异步的（等子进程真正退出）：关闭路径只等待已经登记的工作，不新起副作用。
      while (this.disposals.size > 0) await Promise.all([...this.disposals]);
    })();
    return this.disposing;
  }

  /**
   * 生命周期关闭挂钩：附件 detach、会话租约归还与 Host dispose 都只清属于该范围的实例。
   * 订阅按运行时 owner 各一次，不按请求重复注册。
   */
  private hook(runtime: NativePluginRuntimeAuthority): void {
    if (this.hooked?.runtime === runtime) return;
    this.hooked?.unsubscribe();
    this.hooked = { runtime, unsubscribe: runtime.onClose((event) => this.handleClose(event)) };
  }

  private handleClose(
    event: NativePluginRuntimeCloseEvent,
  ): void | Promise<void> | undefined {
    if (event.kind === "dispose") return this.dispose();
    if (event.kind === "grantsRevoked") {
      const releases: Promise<void>[] = [];
      for (const instance of this.instances.values()) {
        if (instance.pluginId !== event.pluginId || !instance.historyBinding || !instance.historyLease) continue;
        try {
          instance.runtime.authority.verifyBinding(instance.viewBinding);
          instance.runtime.authority.verifyBinding(instance.historyBinding);
        } catch {
          // 没有新通知时也要结束失效租约，中止已经进入读口的重查。
          const release = this.releaseHistory(instance);
          if (release) releases.push(release);
        }
      }
      return Promise.all(releases).then(() => undefined);
    }
    for (const instance of [...this.instances.values()]) {
      const matched =
        event.kind === "attachment"
          ? instance.attachmentId === event.attachmentId
          : instance.sessionId === event.sessionId && instance.workspaceKey === event.workspaceKey;
      if (matched) this.teardown(instance);
    }
    return undefined;
  }

  private findExisting(input: NativePluginPanelRunnerOpenInput): PanelInstance | undefined {
    for (const instance of this.instances.values()) {
      if (
        instance.runtime === input.runtime &&
        instance.attachmentId === input.attachmentId &&
        instance.workspaceKey === input.workspaceKey &&
        instance.sessionId === input.sessionId &&
        instance.pluginId === input.pluginId &&
        instance.contributionId === input.contribution.id
      ) {
        return instance;
      }
    }
    return undefined;
  }

  private find(input: PanelOwner & { instanceId: string }): PanelInstance | undefined {
    const instance = this.instances.get(input.instanceId);
    if (!instance) return undefined;
    // 归属逐项比对：不按实例 ID 单独放行，也不靠 ID 的不可猜性当授权。
    if (
      instance.runtime !== input.runtime ||
      instance.attachmentId !== input.attachmentId ||
      instance.workspaceKey !== input.workspaceKey ||
      instance.sessionId !== input.sessionId
    ) {
      return undefined;
    }
    return instance;
  }

  /**
   * 声明、输入与授权复核：动作必须在可触发集合里，输入只能取该动作自己的表单控件，
   * 两个绑定都必须仍然有效。三者都在惰性启动之前裁决，未通过就不会有子进程。
   */
  private admit(
    instance: PanelInstance,
    input: NativePluginPanelRunnerInvokeInput,
  ): NativePluginPanelReceipt | undefined {
    if (!instance.enabledActionIds.has(input.actionId)) {
      return rejected(input.commandId, "plugin_panel_action_not_enabled");
    }
    const rejection = inputRejection(instance.controls.get(input.actionId), input.input);
    if (rejection) return rejected(input.commandId, rejection);
    try {
      this.authorize(instance);
    } catch (error) {
      return rejected(input.commandId, panelErrorCode(error));
    }
    return undefined;
  }

  private async run(
    instance: PanelInstance,
    input: NativePluginPanelRunnerInvokeInput,
  ): Promise<NativePluginPanelReceipt> {
    let runner: NativePluginRuntimeUiRunner;
    try {
      runner = await this.ensureRunner(instance);
    } catch (error) {
      return errored(input.commandId, receiptCode(error));
    }
    // 惰性启动是异步的：期间实例可能已经关闭（close、detach、租约归还或撤权）。
    if (instance.closed) return rejected(input.commandId, "plugin_capability_detached");
    try {
      await runner.runner.invoke(input.actionId, input.input);
    } catch (error) {
      // 失败同样是交付：关闭、detach、租约归还或撤权发生在子进程调用期间时，它只是中断了
      // 一个已经失效的调用，按当前绑定结算，不把 runner 的中断码当成越界后的执行失败。
      return this.settleFailure(instance, input.commandId, error);
    }
    try {
      // 异步完成后交付前复核：期间撤权、重装、附件换代或租约轮换的结果不交付。
      this.authorize(instance);
    } catch (error) {
      return rejected(input.commandId, panelErrorCode(error));
    }
    return { commandId: input.commandId, outcome: "ok" };
  }

  /**
   * 失败交付：先按当前视图/执行绑定复核，再决定终态。
   *
   * 绑定已归还（close、附件 detach、租约归还、Host dispose）或已撤权/换代时，子进程的中断
   * 只是那次失效的结果，按失效原因结算为 `rejected`；复核仍通过才是越过 Host 边界后的执行
   * 失败，按宿主的 `plugin_runner_*` 码交付 `error`。
   */
  private settleFailure(
    instance: PanelInstance,
    commandId: string,
    error: unknown,
  ): NativePluginPanelReceipt {
    try {
      this.authorize(instance);
    } catch (authorizationError) {
      return rejected(commandId, panelErrorCode(authorizationError));
    }
    return errored(commandId, receiptCode(error));
  }

  /** 惰性创建：打开面板不启动子进程，第一次 invoke 才按需启动并复用。 */
  private ensureRunner(instance: PanelInstance): Promise<NativePluginRuntimeUiRunner> {
    if (!instance.runner) {
      const creating = createNativePluginRuntimeUiRunner({
        bindings: [
          instance.viewBinding,
          instance.runBinding,
          ...(instance.historyBinding ? [instance.historyBinding] : []),
          ...(instance.selectionBinding ? [instance.selectionBinding] : []),
          ...instance.contentBindings.values(),
        ],
        contributionId: instance.contributionId,
        options: { idleStopMs: PANEL_RUNNER_IDLE_STOP_MS },
        owner: instance.runtime,
        readSessionContent: this.readSessionContent,
        readSessionHistory: this.readSessionHistory,
        readSessionSelection: this.readSessionSelection,
      }).then(
        (runner) => {
          // 创建期间已被关闭：立即回收，不把还活着的子进程交给调用方。
          if (instance.closed) {
            void runner.dispose().catch(() => undefined);
            return runner;
          }
          // 历史更新订阅只在这个实例的绑定上打开：撤权、换代与关闭都会让它失效。
          if (this.historyUpdates && instance.historyBinding) {
            instance.historyLease = this.historyUpdates
              .retain({ binding: instance.historyBinding, runner: runner.runner })
              .catch(() => undefined);
          }
          return runner;
        },
        (error: unknown) => {
          // 创建失败不缓存：下一次 invoke 重新按当前授权与安装代次裁决。
          instance.runner = undefined;
          throw error;
        },
      );
      instance.runner = creating;
    }
    return instance.runner;
  }

  private authorize(instance: PanelInstance): void {
    // 展示、执行与每份读绑定都要复核：安装副本、附件代次、owner 租约与授权代次一次覆盖。
    instance.runtime.authority.verifyBinding(instance.viewBinding);
    instance.runtime.authority.verifyBinding(instance.runBinding);
    if (instance.historyBinding) {
      instance.runtime.authority.verifyBinding(instance.historyBinding);
    }
    if (instance.selectionBinding) {
      instance.runtime.authority.verifyBinding(instance.selectionBinding);
    }
    for (const binding of instance.contentBindings.values()) {
      instance.runtime.authority.verifyBinding(binding);
    }
  }

  /** 摘除实例 → 归还绑定 → 异步停止 runner。摘除是同步的，之后的请求立刻按未知实例处理。 */
  private teardown(instance: PanelInstance): void {
    if (instance.closed) return;
    instance.closed = true;
    this.instances.delete(instance.instanceId);
    // 绑定先归还：在途调用与迟到结果在复核处一并失效，不再写入任何内容。
    instance.runtime.authority.releaseBinding(instance.viewBinding.bindingId);
    instance.runtime.authority.releaseBinding(instance.runBinding.bindingId);
    if (instance.historyBinding) instance.runtime.authority.releaseBinding(instance.historyBinding.bindingId);
    if (instance.selectionBinding) {
      instance.runtime.authority.releaseBinding(instance.selectionBinding.bindingId);
    }
    for (const binding of instance.contentBindings.values()) {
      instance.runtime.authority.releaseBinding(binding.bindingId);
    }
    // 更新订阅先释放：之后的提交不再向就要关闭的实例交付。
    const release = this.releaseHistory(instance);
    if (release) this.track(release);
    const runner = instance.runner;
    instance.runner = undefined;
    if (runner) this.track(runner.then((value) => value.dispose(), () => undefined));
  }

  private releaseHistory(instance: PanelInstance): Promise<void> | undefined {
    const lease = instance.historyLease;
    instance.historyLease = undefined;
    return lease?.then((value) => value?.release(), () => undefined);
  }

  private track(work: Promise<void>): void {
    const tracked: Promise<void> = work
      .then(
        () => undefined,
        () => undefined,
      )
      .finally(() => {
        this.disposals.delete(tracked);
      });
    this.disposals.add(tracked);
  }
}

/**
 * 面板错误码映射：权威/运行时错误收口成公开的 `plugin_capability_*`，不解析文案、
 * 不把内部细节交给客户端。list/open 与 invoke 回执共用这一份口径。
 */
export function panelErrorCode(error: unknown): NativePluginPanelErrorCode {
  const failure = error as { code?: unknown; denial?: unknown } | undefined;
  switch (failure?.code) {
    case "plugin_authority_revoked":
      switch (failure.denial) {
        case "not_granted":
          return "plugin_capability_not_granted";
        case "stale_install":
          return "plugin_capability_stale_install";
        case "untrusted_source":
          return "plugin_capability_untrusted_source";
        case "unsupported":
          return "plugin_capability_unsupported";
        default:
          return "plugin_capability_revoked";
      }
    case "plugin_authority_target":
    case "plugin_authority_scope":
      return "plugin_capability_unsupported";
    case "plugin_authority_lease":
    case "plugin_authority_binding":
    case "plugin_authority_attachment":
      return "plugin_capability_detached";
    case "plugin_authority_stale_install":
      return "plugin_capability_stale_install";
    case "plugin_authority_unavailable":
    case "plugin_runtime_unavailable":
      return "plugin_capability_unavailable";
    case "plugin_runtime_surface_unknown":
      return "plugin_capability_unsupported";
    default:
      return "plugin_capability_unavailable";
  }
}
