import { z } from "zod";
import { zcodeWorkspaceRefSchema } from "../picode-protocol-legacy-types.js";
import {
  zcodeNativePluginHistoryRequestSchema,
  zcodeNativePluginHistoryResultSchema,
} from "./native-plugin-session-history.js";

/**
 * 静态与按需 runner 原生会话面板共用的私有帧契约。
 *
 * 帧只出现在 Desktop Host → CLI 的 stdio 通道上：附件身份、连接代次、工作区都由 Host 端口
 * facade 写入，插件侧没有 principal、附件或能力字段，也没有可复用的授权令牌。`invoke` /
 * `close` 只是把一次已绑定的用户手势转成一次调用，帧里没有输出通道：结果只有终态与稳定
 * code，插件自报的文案、会话内容和内部错误都不进入协议。
 *
 * `observe` / `await` / `release` 是快照失效的作用域观察：三个操作只多一个贡献选择器或一个
 * 不透明水位，交付物只有“重新读取整份快照”的信号，不带增量、事件周期或可复用的旧视图引用。
 * `release` 是客户端归还自己那份观察（卸载/关闭，含静态面板），名额立即释放且幂等。
 */

/** 不透明 ID（附件、实例、命令、动作、贡献）在协议层的统一上限。 */
export const NATIVE_PLUGIN_PANEL_ID_MAX_CHARS = 256;
const id = z.string().min(1).max(NATIVE_PLUGIN_PANEL_ID_MAX_CHARS);

/**
 * 终态回执的 code：只接受稳定码形状（小写、下划线/连字符），不承载文案、路径或凭据。
 * 与 runner 帧的 `code` 同量级，便于把插件自报码与 Host 稳定码放在同一个字段。
 */
export const NATIVE_PLUGIN_PANEL_CODE_MAX_CHARS = 64;
const CODE_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const code = z.string().regex(CODE_PATTERN).max(NATIVE_PLUGIN_PANEL_CODE_MAX_CHARS);

const contribution = z.strictObject({
  pluginId: id,
  contributionId: id,
});

/**
 * `list`／`open` 的扩展点选择器：白名单只含已发布装配点——会话侧栏详情（缺省）与状态胶囊的
 * 入口／正文／展开后自动显示的独立区块，会话页头与输入工具栏的入口组，会话消息操作栏，
 * 以及工具附页。缺省不发该字段时 Host 仍裁决 `session.panel`，旧调用方语义不变；
 * `invoke`／`close` 只认打开时签发的实例，没有也不接受扩展点。
 */
export const NATIVE_PLUGIN_PANEL_SLOTS = [
  "session.panel",
  "session.capsule.entry",
  "session.capsule.body",
  "session.capsule.section",
  "session.header",
  "session.composer.toolbar",
  "session.message.actions",
  "session.tool.detail",
] as const;
export const DEFAULT_NATIVE_PLUGIN_PANEL_SLOT: ZCodeNativePluginPanelSlot = "session.panel";
export const zcodeNativePluginPanelSlotSchema = z.enum(NATIVE_PLUGIN_PANEL_SLOTS);
export type ZCodeNativePluginPanelSlot = z.infer<typeof zcodeNativePluginPanelSlotSchema>;

/**
 * 唯一需要选中资源选择器的扩展点：会话消息操作栏。
 *
 * 该扩展点的 `open`／`observe` 必须带 `messageId`（手势时冻结的消息身份），Host 据此重新证明
 * 这条消息属于同一会话；其它扩展点带该字段、或该扩展点缺该字段都按无效帧拒绝。
 * 插件侧没有入口：消息身份只经 Host 端口 facade 进入私有帧。
 */
export const NATIVE_PLUGIN_PANEL_MESSAGE_SLOT: ZCodeNativePluginPanelSlot =
  "session.message.actions";

/**
 * 第二个需要选中资源选择器的扩展点：工具附页。
 *
 * 该扩展点的 `open`／`observe` 必须同时带手势冻结的 `messageId` 与 `toolCallId`：前者复用
 * 消息操作栏的归属证明，后者由工具元数据投影证明该调用属于这条消息。两者都只经 Host 端口
 * facade 进入私有帧，插件侧没有入口。
 */
export const NATIVE_PLUGIN_PANEL_TOOL_SLOT: ZCodeNativePluginPanelSlot = "session.tool.detail";

/**
 * 归一化输入：扁平标量记录，字段名、字段数、单值长度与整体编码字节都有上限。
 * 字节上限与 runner 输入限额一致（`PLUGIN_UI_RUNNER_LIMITS.maxInputBytes`），
 * 因此协议层不会先于 runner 拒掉一份被其接受的输入。
 */
export const NATIVE_PLUGIN_PANEL_INPUT_FIELD_LIMIT = 32;
export const NATIVE_PLUGIN_PANEL_INPUT_KEY_MAX_CHARS = 64;
export const NATIVE_PLUGIN_PANEL_INPUT_MAX_BYTES = 65_536;

/**
 * 属于 Host 才能写的身份、作用域与授权信息。动作输入是插件声明字段归一后的取值，
 * 出现这些键说明调用方在冒充附件/作用域/能力，整帧按无效拒绝，而不是转交给 runner。
 */
export const NATIVE_PLUGIN_PANEL_RESERVED_INPUT_KEYS: readonly string[] = Object.freeze([
  "attachmentId",
  "bindingId",
  "capabilities",
  "capability",
  "clientKind",
  "commandId",
  "connectionGeneration",
  "contributionId",
  "generation",
  "hostId",
  "installGeneration",
  "instanceId",
  "memberId",
  "pluginId",
  "principal",
  "profile",
  "remoteSessionId",
  "sessionId",
  "token",
  "workspaceIdentity",
  "workspaceKey",
  "workspacePath",
]);
const RESERVED_INPUT_KEYS = new Set(NATIVE_PLUGIN_PANEL_RESERVED_INPUT_KEYS);

function encodedByteLength(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}

const inputScalar = z.union([
  z.boolean(),
  z.number().finite(),
  // 字符串的实际上限是整体编码字节数；这里只挡住明显超出预算的单值。
  z.string().max(NATIVE_PLUGIN_PANEL_INPUT_MAX_BYTES),
]);

/**
 * `input?`：声明字段归一后的平面取值（字符串/有限数字/布尔）。
 * 对象、数组、null 与非有限数一律拒绝，避免把嵌套结构或 `NaN` 送进 runner；
 * 字段数、保留键与整体编码字节在形状校验之后统一复核，超限同样整帧拒绝。
 */
export const zcodeNativePluginPanelInputSchema = z
  .record(z.string().min(1).max(NATIVE_PLUGIN_PANEL_INPUT_KEY_MAX_CHARS), inputScalar)
  .superRefine((value, ctx) => {
    const keys = Object.keys(value);
    if (keys.length > NATIVE_PLUGIN_PANEL_INPUT_FIELD_LIMIT) {
      ctx.addIssue({
        code: "custom",
        message: `Plugin panel input exceeds ${NATIVE_PLUGIN_PANEL_INPUT_FIELD_LIMIT} fields`,
      });
    }
    for (const key of keys) {
      if (RESERVED_INPUT_KEYS.has(key)) {
        ctx.addIssue({
          code: "custom",
          message: `Plugin panel input must not set host-owned field ${key}`,
        });
      }
    }
    if (encodedByteLength(value) > NATIVE_PLUGIN_PANEL_INPUT_MAX_BYTES) {
      ctx.addIssue({
        code: "custom",
        message: `Plugin panel input exceeds ${NATIVE_PLUGIN_PANEL_INPUT_MAX_BYTES} bytes`,
      });
    }
  });
export type ZCodeNativePluginPanelInput = z.infer<typeof zcodeNativePluginPanelInputSchema>;

/**
 * 面板失效水位：CLI 签发、客户端只原样回传。
 *
 * 形状固定便于校验，内容不解析：水位按「附件 + 工作区 + 会话 + 扩展点 + 插件 + 贡献」绑定，
 * 所以调用方自造的编号、别的附件与已退休的水位都只能得到 `closed`。
 */
export const NATIVE_PLUGIN_PANEL_WATERMARK_MAX_CHARS = 128;
const WATERMARK_PATTERN = /^[A-Za-z0-9_-]+$/;
export const zcodeNativePluginPanelWatermarkSchema = z
  .string()
  .min(1)
  .max(NATIVE_PLUGIN_PANEL_WATERMARK_MAX_CHARS)
  .regex(WATERMARK_PATTERN);

/**
 * 失效观察的有界预算。
 *
 * `holdMs` 是一次 `await` 的最长停等窗口：到期回答 `idle`（水位不变），不当作失效，也不长期
 * 占用一条请求。它必须小于宿主端口对该帧的请求超时，否则端口会先把请求当失败。
 * `maxPerAttachment` 是同一附件上同时成立的观察上限：超出时新的 `observe` 被拒，不由静默淘汰
 * 制造“看起来还活着”的水位。
 */
export const NATIVE_PLUGIN_PANEL_OBSERVATION_LIMITS = {
  holdMs: 10_000,
  maxPerAttachment: 32,
  maxWatermarkChars: NATIVE_PLUGIN_PANEL_WATERMARK_MAX_CHARS,
} as const;

const panelOperationUnion = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("list"), slot: zcodeNativePluginPanelSlotSchema.optional() }),
  contribution.extend({
    kind: z.literal("open"),
    displayOnly: z.literal(true).optional(),
    slot: zcodeNativePluginPanelSlotSchema.optional(),
    /** 选中消息身份：只有会话消息操作栏与工具附页带，且必须带；插件侧没有入口。 */
    messageId: id.optional(),
    /** 选中工具调用身份：只有工具附页带，且必须带；不透明选择器，插件侧没有入口。 */
    toolCallId: id.optional(),
  }),
  z.strictObject({
    kind: z.literal("invoke"),
    // runner 实例由 Host 在打开时签发；命令与动作只允许引用该实例上已声明的动作。
    instanceId: id,
    commandId: id,
    actionId: id,
    input: zcodeNativePluginPanelInputSchema.optional(),
  }),
  z.strictObject({ kind: z.literal("close"), instanceId: id }),
  contribution.extend({
    kind: z.literal("readHistory"),
    query: zcodeNativePluginHistoryRequestSchema,
  }),
  /**
   * 失效观察的基线：与 `open` 同一份严格贡献选择器（插件 + 贡献 + 可选扩展点）。
   * 服务端在这个操作里复核附件、会话租约与 `session.panel.view`，成功才签发水位。
   */
  contribution.extend({
    kind: z.literal("observe"),
    slot: zcodeNativePluginPanelSlotSchema.optional(),
    messageId: id.optional(),
    toolCallId: id.optional(),
  }),
  /** 停等接收：只接受该视图自己的水位；别处拿到的编号一律按已退休处理。 */
  contribution.extend({
    kind: z.literal("await"),
    slot: zcodeNativePluginPanelSlotSchema.optional(),
    watermark: zcodeNativePluginPanelWatermarkSchema,
  }),
  /**
   * 归还自己那份观察：客户端卸载、关闭或换代时按自己拿到的水位释放，名额立即回到附件预算。
   * 只带水位（不带贡献选择器）是因为它最常在撤权、会话结束之后才发生，此时不该重新裁决
   * 授权或作用域；服务端只退休该附件上的那一份观察，并幂等回答 `closed`。
   */
  z.strictObject({
    kind: z.literal("release"),
    watermark: zcodeNativePluginPanelWatermarkSchema,
  }),
]);

/**
 * 选中资源选择器的配对规则：`messageId` / `toolCallId` 只属于它们的 `open` / `observe`。
 *
 * - 消息操作栏必须给 `messageId`；工具附页必须同时给 `messageId` 与 `toolCallId`
 *   （消息复用同一个归属证明，工具调用由工具元数据投影证明）。缺选择器的打开会在 Host 侧
 *   无法证明目标，不能靠"缺省不限"回退。
 * - 其它扩展点不接受任一选择器：避免把一个消息或工具身份带到胶囊/页头/侧栏，也避免用它在
 *   别的视图里探内容。
 * `list`（与具体资源无关的会话级列举）、`invoke` / `close`（只认实例）与 `await` / `release`
 * （只认水位）压根没有这两个字段，因此这些帧带上它们都按无效帧拒绝。
 */
export const zcodeNativePluginPanelOperationSchema = panelOperationUnion.superRefine(
  (operation, ctx) => {
    if (operation.kind !== "open" && operation.kind !== "observe") return;
    const messageSlot = operation.slot === NATIVE_PLUGIN_PANEL_MESSAGE_SLOT;
    const toolSlot = operation.slot === NATIVE_PLUGIN_PANEL_TOOL_SLOT;
    if (toolSlot) {
      if (operation.messageId === undefined) {
        ctx.addIssue({
          code: "custom",
          message: `Plugin panel ${operation.kind} for ${NATIVE_PLUGIN_PANEL_TOOL_SLOT} requires messageId`,
        });
      }
      if (operation.toolCallId === undefined) {
        ctx.addIssue({
          code: "custom",
          message: `Plugin panel ${operation.kind} for ${NATIVE_PLUGIN_PANEL_TOOL_SLOT} requires toolCallId`,
        });
      }
      return;
    }
    if (operation.messageId === undefined) {
      if (messageSlot) {
        ctx.addIssue({
          code: "custom",
          message: `Plugin panel ${operation.kind} for ${NATIVE_PLUGIN_PANEL_MESSAGE_SLOT} requires messageId`,
        });
      }
    } else if (!messageSlot) {
      ctx.addIssue({
        code: "custom",
        message: `Plugin panel messageId is only accepted with ${NATIVE_PLUGIN_PANEL_MESSAGE_SLOT} or ${NATIVE_PLUGIN_PANEL_TOOL_SLOT}`,
      });
    }
    if (operation.toolCallId !== undefined) {
      ctx.addIssue({
        code: "custom",
        message: `Plugin panel toolCallId is only accepted with ${NATIVE_PLUGIN_PANEL_TOOL_SLOT}`,
      });
    }
  },
);
export type ZCodeNativePluginPanelOperation = z.infer<typeof zcodeNativePluginPanelOperationSchema>;

/** 动作终态：`ok` 已提交，`error` 执行失败，`rejected` 未越过 Host 的授权/校验边界。 */
export const NATIVE_PLUGIN_PANEL_INVOKE_OUTCOMES = ["ok", "error", "rejected"] as const;
export const zcodeNativePluginPanelInvokeOutcomeSchema = z.enum(
  NATIVE_PLUGIN_PANEL_INVOKE_OUTCOMES,
);
export type ZCodeNativePluginPanelInvokeOutcome = z.infer<
  typeof zcodeNativePluginPanelInvokeOutcomeSchema
>;

export const zcodeNativePluginPanelTargetSchema = z.strictObject({
  workspacePath: z.string().min(1).max(4096),
  workspaceIdentity: z.string().min(1).max(4096).optional(),
  remoteSessionId: id.optional(),
  sessionId: id,
  operation: zcodeNativePluginPanelOperationSchema,
});
export type ZCodeNativePluginPanelTarget = z.infer<typeof zcodeNativePluginPanelTargetSchema>;

/** 私有 stdio 帧。连接身份只能由 Desktop Host 的端口 facade 写入。 */
export const zcodeNativePluginPanelParamsSchema = z.strictObject({
  attachmentId: id,
  connectionGeneration: z.number().int().positive(),
  workspace: zcodeWorkspaceRefSchema,
  sessionId: id,
  operation: zcodeNativePluginPanelOperationSchema,
});

const panel = contribution.extend({
  title: z.string().min(1).max(200),
  /**
   * Host 解析后的实际扩展点：客户端据此把贡献投影到对应挂载点。
   * 缺省表示旧 Host 没有回报扩展点，胶囊投影据此不取该项（fail closed）。
   */
  slot: zcodeNativePluginPanelSlotSchema.optional(),
  /**
   * 胶囊入口显式指向的正文贡献 ID（`session.capsule.body`）。
   * 只由 Host 在正文同属一份装配代次、且仍按 `session.panel.view` 获准展示时回报；
   * 缺省表示没有可打开的正文，客户端因此不展开，也不以此字段推导任何授权。
   */
  bodyContributionId: id.optional(),
});
export const NATIVE_PLUGIN_PANEL_LIMIT = 32;
export const NATIVE_PLUGIN_PANEL_ACTION_LIMIT = 32;
/**
 * 本端共享的会话面板 runner 实例预算：同一 Host 进程内同时存在的执行句柄上限。
 *
 * 预算是整端共享的，侧栏面板、胶囊正文与胶囊展开区块都从这一份额度里取；客户端按这份数字
 * 给自己的自动挂载留出余量，因此它必须与 Host 注册表的上限是同一个数字。
 */
export const NATIVE_PLUGIN_PANEL_RUNNER_INSTANCE_LIMIT = 8;
// SDK 的唯一节点解析器在装配和渲染边界校验树；协议层限制编码尺寸，不接受无限制嵌套对象。
export const NATIVE_PLUGIN_PANEL_VIEW_JSON_MAX_CHARS = 256_000;
export const zcodeNativePluginPanelResultSchema = z.discriminatedUnion("status", [
  z.strictObject({
    status: z.literal("listed"),
    panels: z.array(panel).max(NATIVE_PLUGIN_PANEL_LIMIT),
  }),
  z.strictObject({
    status: z.literal("opened"),
    panel: panel.extend({
      viewJson: z.string().min(2).max(NATIVE_PLUGIN_PANEL_VIEW_JSON_MAX_CHARS),
      actionIds: z.array(id).max(NATIVE_PLUGIN_PANEL_ACTION_LIMIT),
      coldHistoryAvailable: z.literal(true).optional(),
      /**
       * 按需 runner 面板的实例句柄：`instanceId` 只能用于同一附件/工作区/会话的后续
       * `invoke`/`close`，`enabledActionIds` 是本次快照授权的动作子集。静态面板没有这个字段。
       */
      runner: z
        .strictObject({
          instanceId: id,
          enabledActionIds: z.array(id).max(NATIVE_PLUGIN_PANEL_ACTION_LIMIT),
        })
        .optional(),
    }),
  }),
  z.strictObject({
    status: z.literal("invoked"),
    commandId: id,
    outcome: zcodeNativePluginPanelInvokeOutcomeSchema,
    code: code.optional(),
  }),
  /** `close` 的幂等回执；`release` 也回同一终态（`closed` 不是错误，不携带其它字段）。 */
  z.strictObject({ status: z.literal("closed") }),
  z.strictObject({ status: z.literal("history"), history: zcodeNativePluginHistoryResultSchema }),
  /** `observe` 签发的基线水位；形状见 `zcodeNativePluginPanelWatermarkSchema`。 */
  z.strictObject({
    status: z.literal("observed"),
    watermark: zcodeNativePluginPanelWatermarkSchema,
  }),
  /** 该视图的这份快照已失效：客户端必须重新 `open`，不重放旧引用。水位就此退休。 */
  z.strictObject({ status: z.literal("invalidated") }),
  /** 停等窗口内没有变化：水位不变，可以继续 `await`。 */
  z.strictObject({
    status: z.literal("idle"),
    watermark: zcodeNativePluginPanelWatermarkSchema,
  }),
]);
export type ZCodeNativePluginPanelResult = z.infer<typeof zcodeNativePluginPanelResultSchema>;
