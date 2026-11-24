import { z } from "zod";

/**
 * 私有 stdio 帧 `nativePlugin/readProjects`（OpenSpec `add-native-plugin-platform` 3.1 的
 * 插件项目目录读面）。
 *
 * 帧参数有两条严格分支：
 * - 省略参数或 `{}`：整份有界快照（`projects.read`），形状与语义不变；
 * - `{ page: { revision, offset, limit? } }`：显式分页 opt-in（`projects.list`），由独立能力授权。
 *
 * 两条分支都无法自报工作区、附件、成员 id 或任何路径：读取目标只由 Host 从当前受信附件推导
 * （窗口 Host 的项目目录所有者）。投影是 `ProjectCatalogNavigationTarget` 的列表：只含成员 id
 * 与类型，不含 `workspacePath` / `workspaceIdentity` / `workspaceKey` / 别名，插件不能据此拼出
 * 目录或文件系统地址。
 *
 * 结果只有四种：一次**有界**快照、一**页**、稳定的修订号冲突码，或 `unavailable`（没有窗口目录、
 * 读取失败、非受信附件、帧形状不合法）。错误详情与文件系统异常留在 Host，不回传插件。
 */

/** 帧边界上限：与所有者动作面的 `memberId` 同口径；分页只在这个窗口内分块。 */
export const NATIVE_PLUGIN_PROJECTS_LIMITS = {
  /** 一次交付的项目成员上限；超过部分不交付，由 `truncated` 如实标记。 */
  maxProjects: 200,
  maxMemberIdChars: 256,
  /** 分页缺省页大小。 */
  defaultPageSize: 50,
  /** 单页上限：一页最多交付这么多成员。 */
  maxPageSize: 100,
} as const;

/** 项目成员引用：只有 id 与类型，没有路径、身份键或别名。 */
export const zcodeNativePluginProjectSchema = z.strictObject({
  memberId: z.string().min(1).max(NATIVE_PLUGIN_PROJECTS_LIMITS.maxMemberIdChars),
  kind: z.enum(["local", "remote"]),
});

export type ZCodeNativePluginProject = z.infer<typeof zcodeNativePluginProjectSchema>;

const counter = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

export const zcodeNativePluginProjectsViewSchema = z.strictObject({
  /** 目录提交序号，来自所有者；附件与插件都不各自编号。 */
  revision: z.number().int().positive(),
  projects: z.array(zcodeNativePluginProjectSchema).max(NATIVE_PLUGIN_PROJECTS_LIMITS.maxProjects),
  /** true 表示超过本次交付上限还有成员未交付；分页读面见 `zcodeNativePluginProjectsPageSchema`。 */
  truncated: z.boolean(),
});

export type ZCodeNativePluginProjectsView = z.infer<typeof zcodeNativePluginProjectsViewSchema>;

/**
 * 显式分页选择器（`projects.list`）。只有修订号、页位置与页大小：
 * 工作区、附件、成员目标与路径都不在其中，多一个字段整帧拒绝。
 */
export const zcodeNativePluginProjectsPageRequestSchema = z.strictObject({
  /** 插件上次读到的目录修订号；与所有者当前提交不一致时整页拒绝。 */
  revision: z.number().int().positive(),
  /** 页起点；在有界交付窗口内。 */
  offset: counter.max(NATIVE_PLUGIN_PROJECTS_LIMITS.maxProjects),
  /** 单页上限；缺省用 `defaultPageSize`。 */
  limit: z.number().int().min(1).max(NATIVE_PLUGIN_PROJECTS_LIMITS.maxPageSize).optional(),
});

export type ZCodeNativePluginProjectsPageRequest = z.infer<
  typeof zcodeNativePluginProjectsPageRequestSchema
>;

/** 整份快照分支（`projects.read`）：严格空对象，形状与语义都不变。 */
export const zcodeNativePluginProjectsSnapshotParamsSchema = z.strictObject({});

/** 分页分支（`projects.list`）。 */
export const zcodeNativePluginProjectsPageParamsSchema = z.strictObject({
  page: zcodeNativePluginProjectsPageRequestSchema,
});

/**
 * 帧参数：两条严格分支的联合。没有工作区、附件、目标成员或初始化标记，
 * 也没有游标或续页令牌——分页只靠修订号 + 页位置。
 */
export const zcodeNativePluginProjectsParamsSchema = z.union([
  zcodeNativePluginProjectsSnapshotParamsSchema,
  zcodeNativePluginProjectsPageParamsSchema,
]);

export type ZCodeNativePluginProjectsParams = z.infer<typeof zcodeNativePluginProjectsParamsSchema>;

/**
 * 一页项目成员。`revision` 必须等于请求里的修订号；页位置必须与交付的成员自洽：
 * `hasMore` 与 `nextOffset` 由 `offset + projects.length` 推导，非空页才可能还有下一页。
 */
export const zcodeNativePluginProjectsPageSchema = z
  .strictObject({
    revision: z.number().int().positive(),
    projects: z
      .array(zcodeNativePluginProjectSchema)
      .max(NATIVE_PLUGIN_PROJECTS_LIMITS.maxPageSize),
    offset: counter,
    hasMore: z.boolean(),
    /** 下一页的偏移；只有 `hasMore` 为 true 时出现。 */
    nextOffset: counter.optional(),
  })
  .refine(
    (page) =>
      page.offset + page.projects.length <= NATIVE_PLUGIN_PROJECTS_LIMITS.maxProjects &&
      // 空页不能声称还有下一页，否则调用方会原地循环。
      (!page.hasMore || page.projects.length > 0),
    { message: "page position must agree with the delivered members", path: ["hasMore"] },
  )
  .refine(
    (page) => page.nextOffset === (page.hasMore ? page.offset + page.projects.length : undefined),
    {
      message: "nextOffset must be derived from the delivered page",
      path: ["nextOffset"],
    },
  );

export type ZCodeNativePluginProjectsPage = z.infer<typeof zcodeNativePluginProjectsPageSchema>;

/** 帧能回答的稳定失败码；帧上只回码，不回文案。 */
export const NATIVE_PLUGIN_PROJECTS_ERROR_CODES = ["revision_conflict"] as const;

export const zcodeNativePluginProjectsErrorCodeSchema = z.enum(NATIVE_PLUGIN_PROJECTS_ERROR_CODES);

export type ZCodeNativePluginProjectsErrorCode = z.infer<
  typeof zcodeNativePluginProjectsErrorCodeSchema
>;

/** 响应帧：整份快照、一页、稳定失败码或不可用；不回传路径、校验细节或异常文本。 */
export const zcodeNativePluginProjectsResultSchema = z.discriminatedUnion("status", [
  z.strictObject({
    status: z.literal("available"),
    view: zcodeNativePluginProjectsViewSchema,
  }),
  z.strictObject({
    status: z.literal("page"),
    view: zcodeNativePluginProjectsPageSchema,
  }),
  z.strictObject({
    status: z.literal("failed"),
    code: zcodeNativePluginProjectsErrorCodeSchema,
  }),
  z.strictObject({ status: z.literal("unavailable") }),
]);

export type ZCodeNativePluginProjectsResult = z.infer<typeof zcodeNativePluginProjectsResultSchema>;

/**
 * 分页读帧交给插件的交付面：一页、稳定失败码或不可用。
 * 整份快照不属于这条路径，插件也不能用分页选择器拿到未分页的形状。
 */
export const zcodeNativePluginProjectsPageResultSchema = z.discriminatedUnion("status", [
  z.strictObject({
    status: z.literal("page"),
    view: zcodeNativePluginProjectsPageSchema,
  }),
  z.strictObject({
    status: z.literal("failed"),
    code: zcodeNativePluginProjectsErrorCodeSchema,
  }),
  z.strictObject({ status: z.literal("unavailable") }),
]);

export type ZCodeNativePluginProjectsPageResult = z.infer<
  typeof zcodeNativePluginProjectsPageResultSchema
>;
