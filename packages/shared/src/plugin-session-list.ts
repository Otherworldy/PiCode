import { z } from "zod";
import { zcodeNativePluginWorkspaceTaskReadParamsSchema } from "./plugin-task-services.js";

/**
 * 私有 stdio 帧 `nativePlugin/readSessionList`（OpenSpec `add-native-plugin-platform` 3.2 的
 * 会话列表读面）。
 *
 * 帧只承载两件事：CLI 绑定当前工作区的 identity/path，以及原样的插件载荷。工作区字段只用于与
 * Host 已托管工作区比对——读取目标、作用域与分页条件都由 Host 侧绑定与适配器裁决，插件既不能
 * 指定也不能覆盖别的工作区。载荷是不透明的：`kind` / `sortBy` / `search` / `offset` / `limit`
 * 的白名单与上限由宿主适配器（`plugin-session-metadata`）复核。
 *
 * 结果只有三种：`unavailable`（没读到）、`failed`（稳定错误码）或一次**有界**页。页里带
 * `offset` / `hasMore` / `nextOffset`，因此分页语义保持原样；投影不含工作区路径、身份键、
 * 会话正文或成员关系（置顶/归档由查询的 `kind` 决定，不在条目里）。
 */

/**
 * 帧边界上限。数值权威仍在宿主适配器（`PLUGIN_TASK_METADATA_*`）；这里只是同一组数字的 wire
 * 镜像，`packages/services/src/picode-agent/nativePluginSessionList.test.ts` 守住两边一致。
 */
export const NATIVE_PLUGIN_SESSION_LIST_LIMITS = {
  /** 一次交付的条目上限，与 `PLUGIN_TASK_METADATA_MAX_LIMIT` 同值。 */
  maxItems: 100,
  /** 单页能触达的最大行数（`offset + limit`），与 `PLUGIN_TASK_METADATA_MAX_SCAN` 同值。 */
  maxScanRows: 500,
  /** 标题字符上限，与 `PLUGIN_TASK_METADATA_MAX_TITLE_LENGTH` 同值。 */
  maxTitleChars: 200,
  /** 会话 id 字符上限；与其它插件帧的 id 口径一致。 */
  maxSessionIdChars: 200,
} as const;

/**
 * 列表种类。宿主端 `ZCodeTaskListKind` 是权威，这里的镜像由 services 的类型断言与测试守住：
 * 多一个或少一个值都编译不过 / 测试失败。
 */
export const NATIVE_PLUGIN_SESSION_LIST_KINDS = [
  "timeline",
  "active",
  "pinned",
  "archived",
] as const;

export type ZCodeNativePluginSessionListKind = (typeof NATIVE_PLUGIN_SESSION_LIST_KINDS)[number];

export const NATIVE_PLUGIN_SESSION_LIST_SORT_BY = ["created", "updated"] as const;

export type ZCodeNativePluginSessionListSortBy =
  (typeof NATIVE_PLUGIN_SESSION_LIST_SORT_BY)[number];

/** 适配器交付过的全部失败码；帧上只回码，不回领域文案。 */
export const PLUGIN_SESSION_LIST_ERROR_CODES = ["invalid_request", "list_failed"] as const;

export type PluginSessionListErrorCode = (typeof PLUGIN_SESSION_LIST_ERROR_CODES)[number];

const counter = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

/** 单条会话元数据：与适配器的 `PluginTaskMetadataSession` 同形，去掉写回执才有的成员字段。 */
export const zcodeNativePluginSessionSummarySchema = z.strictObject({
  sessionId: z.string().min(1).max(NATIVE_PLUGIN_SESSION_LIST_LIMITS.maxSessionIdChars),
  title: z.string().max(NATIVE_PLUGIN_SESSION_LIST_LIMITS.maxTitleChars),
  /** 显式标题的版本；活动、自动标题与状态更新不推进它。 */
  titleRevision: counter.optional(),
  /** 最近一次置为未读的时刻；缺省表示已读。 */
  unreadAt: counter.optional(),
  createdAt: counter,
  updatedAt: counter,
});

export type ZCodeNativePluginSessionSummary = z.infer<typeof zcodeNativePluginSessionSummarySchema>;

/**
 * 一页会话列表。`total` 是作用域内的完整条数，页位置必须与 `items` 自洽：
 * `hasMore` 与 `nextOffset` 由 `offset + items.length` 推导，不自洽就是宿主映射 bug。
 */
export const zcodeNativePluginSessionListPageSchema = z
  .strictObject({
    kind: z.enum(NATIVE_PLUGIN_SESSION_LIST_KINDS),
    items: z
      .array(zcodeNativePluginSessionSummarySchema)
      .max(NATIVE_PLUGIN_SESSION_LIST_LIMITS.maxItems),
    total: counter,
    offset: counter,
    hasMore: z.boolean(),
    /** 下一页的 offset；只有 `hasMore` 为 true 时出现。 */
    nextOffset: counter.optional(),
  })
  .refine(
    (page) =>
      (page.items.length === 0 || page.offset + page.items.length <= page.total) &&
      page.hasMore === page.offset + page.items.length < page.total &&
      page.nextOffset === (page.hasMore ? page.offset + page.items.length : undefined),
    { message: "page position must agree with the delivered items", path: ["hasMore"] },
  );

export type ZCodeNativePluginSessionListPage = z.infer<
  typeof zcodeNativePluginSessionListPageSchema
>;

/**
 * 请求帧：与待办/自动化的工作区读取共用同一形状（CLI 绑定工作区 + 原样载荷）。
 * 能力取舍发生在宿主授权与投影，不在帧结构里。
 */
export const zcodeNativePluginSessionListParamsSchema =
  zcodeNativePluginWorkspaceTaskReadParamsSchema;

export type ZCodeNativePluginSessionListParams = z.infer<
  typeof zcodeNativePluginSessionListParamsSchema
>;

/** 响应帧：有界页、适配器稳定码或不可用；不回传校验细节、路径或异常文本。 */
export const zcodeNativePluginSessionListResultSchema = z.discriminatedUnion("status", [
  z.strictObject({
    status: z.literal("available"),
    view: zcodeNativePluginSessionListPageSchema,
  }),
  z.strictObject({
    status: z.literal("failed"),
    code: z.enum(PLUGIN_SESSION_LIST_ERROR_CODES),
  }),
  z.strictObject({ status: z.literal("unavailable") }),
]);

export type ZCodeNativePluginSessionListResult = z.infer<
  typeof zcodeNativePluginSessionListResultSchema
>;
