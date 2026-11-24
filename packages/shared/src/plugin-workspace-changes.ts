import { z } from "zod";

/**
 * 私有 stdio 帧 `nativePlugin/workspaceChanges`（OpenSpec `add-native-plugin-platform` 4.3 的
 * 有界变更监听）。
 *
 * 帧只承载两件事：CLI 绑定当前工作区的 identity/path，以及这次要做的 `step`。工作区字段只用于与
 * Host 已连接客户端的工作区比对——监听目标始终取 Host 侧的托管工作区，插件既不能指定也不能覆盖。
 *
 * 三个 step 是同一份请求/应答通道上的停等接收，不是事件流：
 *
 * - `subscribe`：开一份订阅，Host 签发 `subscriptionId`（幂等，同一实例复用）；
 * - `next`：Host 挂起这次请求，直到该订阅观察到一个合并后的失效（`changed`），或挂起时间达到
 *   `holdMs` 仍没有变化（`idle`，订阅仍然有效），或订阅已经被释放（`released`）；
 * - `release`：结束订阅，Host 关闭 watcher 并回答 `released`。
 *
 * 交付物是**失效**，不是文件事实：`changed` 只有一格序号，没有路径、文件名、内容、工作区 key 或
 * 文件系统错误。插件收到失效后自行重读有界视图（`nativePlugin/readWorkspaceFiles` /
 * `nativePlugin/readWorkspaceGit`），读取上限与路径校验不变。
 */

export const NATIVE_PLUGIN_WORKSPACE_CHANGES_LIMITS = {
  /** `subscriptionId` 的最大字符数：Host 签发的编号远短于此。 */
  maxSubscriptionIdChars: 64,
  /** 停等接收的最长挂起时间（毫秒）。调用方按它设置该请求的超时。 */
  holdMs: 20_000,
} as const;

/**
 * 同一帧上可选择的工作区级失效事件（OpenSpec 4.4 的领域变更订阅）。
 *
 * - `workspace.changed`：工作区文件失效（4.3 的文件/Git 读取）。
 * - `workspace.todos.changed`：待办领域所有者提交了一条写（4.4）。
 * - `workspace.automations.changed`：自动化领域所有者提交了一条写（4.4）。
 * - `projects.changed`：窗口 Host 的项目目录所有者提交了一次目录变更（3.1）。
 *
 * 事件 ID 是闭合枚举：它就是这一帧能观察的全部领域，不接任意字符串。缺省按
 * `workspace.changed` 解释，因此 4.3 的旧帧不需要改。
 */
export const ZCODE_NATIVE_PLUGIN_WORKSPACE_CHANGE_EVENTS = [
  "workspace.changed",
  "workspace.todos.changed",
  "workspace.automations.changed",
  "projects.changed",
] as const;

export type ZCodeNativePluginWorkspaceChangeEvent =
  (typeof ZCODE_NATIVE_PLUGIN_WORKSPACE_CHANGE_EVENTS)[number];

/** 旧帧不带 `event`：默认就是这个 ID，语义与 4.3 完全一致。 */
export const ZCODE_NATIVE_PLUGIN_WORKSPACE_CHANGE_DEFAULT_EVENT =
  "workspace.changed" satisfies ZCodeNativePluginWorkspaceChangeEvent;

const workspaceChangeEventSchema = z.enum(ZCODE_NATIVE_PLUGIN_WORKSPACE_CHANGE_EVENTS);

/** 控制字符按码位判断：与文件读取帧的 `containsControlCharacters` 同一口径。 */
function containsControlCharacters(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

/** Host 签发的订阅编号：只是本 Host 内的递增标号（如 `wc-3`），不含路径或工作区信息。 */
const subscriptionIdSchema = z
  .string()
  .min(1)
  .max(NATIVE_PLUGIN_WORKSPACE_CHANGES_LIMITS.maxSubscriptionIdChars)
  // 字符集合就是边界：路径分隔符、空白、控制字符与本地化字符都不在编号里。
  .refine((value) => /^[A-Za-z0-9_-]+$/u.test(value) && !containsControlCharacters(value), {
    message: "must be a Host-issued subscription id",
  });

/** 失效序号：每次观察到的失效前进一格；合并后的交付可以跳号。 */
const revisionSchema = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);

/** 工作区块：只用于与 Host 托管工作区比对，不参与寻址。 */
const workspaceSchema = z.strictObject({
  workspacePath: z.string().trim().min(1),
  workspaceIdentity: z.string().trim().min(1).optional(),
});

/**
 * 请求帧：`step` 判别。三个 step 都带工作区块——每个请求都要重新比对一次托管工作区，Host 不会
 * 因为上一帧通过就沿用绑定。未知字段整帧无效。
 *
 * `event` 是可选的事件选择器：缺省为 `workspace.changed`（4.3 文件失效）。它只选择观察哪一份
 * 领域失效，不改变作用域（三者都是 `workspace`），也不能用来指定工作区。
 */
export const zcodeNativePluginWorkspaceChangesParamsSchema = z.discriminatedUnion("step", [
  z.strictObject({
    step: z.literal("subscribe"),
    workspace: workspaceSchema,
    event: workspaceChangeEventSchema.optional(),
  }),
  z.strictObject({
    step: z.literal("next"),
    workspace: workspaceSchema,
    subscriptionId: subscriptionIdSchema,
    event: workspaceChangeEventSchema.optional(),
  }),
  z.strictObject({
    step: z.literal("release"),
    workspace: workspaceSchema,
    subscriptionId: subscriptionIdSchema,
    event: workspaceChangeEventSchema.optional(),
  }),
]);

export type ZCodeNativePluginWorkspaceChangesParams = z.infer<
  typeof zcodeNativePluginWorkspaceChangesParamsSchema
>;

/**
 * 响应帧：五个形状。
 *
 * - `subscribed`：订阅已建立，带 Host 签发的编号；
 * - `changed`：一次合并后的失效，只带该订阅的序号；
 * - `idle`：停等窗口内没有变化，订阅仍然有效，调用方继续发 `next`；
 * - `released`：该实例已经没有这份订阅（已释放、已断开或编号不属于它），继续接收需要重新订阅；
 * - `unavailable`：这次不成立（帧无效、client 不受信、工作区不匹配、远端、Host 没有端口、重复
 *   `next`、交付前复核失败）。
 */
export const zcodeNativePluginWorkspaceChangesResultSchema = z.discriminatedUnion("status", [
  z.strictObject({
    status: z.literal("subscribed"),
    subscriptionId: subscriptionIdSchema,
  }),
  z.strictObject({
    status: z.literal("changed"),
    revision: revisionSchema,
  }),
  z.strictObject({ status: z.literal("idle") }),
  z.strictObject({ status: z.literal("released") }),
  z.strictObject({ status: z.literal("unavailable") }),
]);

export type ZCodeNativePluginWorkspaceChangesResult = z.infer<
  typeof zcodeNativePluginWorkspaceChangesResultSchema
>;

/** 未交付时的唯一答复：不带校验细节、工作区路径或异常文本。 */
export const ZCODE_NATIVE_PLUGIN_WORKSPACE_CHANGES_UNAVAILABLE: ZCodeNativePluginWorkspaceChangesResult =
  { status: "unavailable" };
