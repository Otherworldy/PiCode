import { z } from "zod";
import { pluginHostPreferencesEventSchema } from "../plugin-host-preferences.js";
import { NATIVE_PLUGIN_PROJECTS_LIMITS } from "../plugin-projects.js";

export const NATIVE_PLUGIN_PAGE_MAX_BYTES = 4 * 1024 * 1024;
export const NATIVE_PLUGIN_PAGE_MAX_PATH_CHARS = 512;
export const NATIVE_PLUGIN_PAGE_MAX_LISTED = 32;
export const NATIVE_PLUGIN_PAGE_MAX_NAVIGATION_ENTRIES = 32;

const pluginId = z.string().min(1).max(256);
const contributionId = z.string().min(1).max(64);
const instanceId = z.string().min(1).max(128);
const token = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const generation = z.number().int().positive();
const relativePath = z.string().min(1).max(NATIVE_PLUGIN_PAGE_MAX_PATH_CHARS);
const workspace = z.strictObject({
  workspacePath: z.string().min(1).max(4096),
  workspaceIdentity: z.string().min(1).max(4096).optional(),
  remoteSessionId: z.string().min(1).max(256).optional(),
});
/**
 * 选中会话选择器：只有 `session.row` 的打开可以带它，用来把用户真正操作的那一行冻结进实例。
 * 它是选择器而不是授权：CLI 必须按认证附件的工作区 key 核对该会话的活动 owner 租约。
 */
const sessionId = z.string().min(1).max(200);
/**
 * 选中项目目录成员选择器：只有 `project.menu` 的打开可以带它，用来把菜单所在的那一行冻结进实例。
 * 它是选择器而不是授权：CLI 没有目录，存在性与地址仍由窗口 Host 的目录所有者裁决。
 * 上限与 `projects.read` 投影的成员 id 同一口径。
 */
const memberId = z
  .string()
  .min(1)
  .max(NATIVE_PLUGIN_PROJECTS_LIMITS.maxMemberIdChars)
  .refine(
    (value) => value.trim().length > 0,
    "Choose the project member for a selected project menu",
  );
/**
 * 已安装插件详情选择器：只有 `plugins.detail` 的列举与打开可以带它，用来把用户正在查看的
 * 已安装插件冻结成目标。它是选择器而不是授权：贡献必须属于同一插件，展示与执行仍按既有区块授权复核。
 */
const installedPluginId = z.string().trim().min(1).max(256);
export const zcodeNativePluginWorkspaceSectionSlotSchema = z.enum([
  "project.row",
  "project.menu",
  "session.row",
  "workspace.git.actions",
  "workspace.files.actions",
  "workspace.todos.actions",
  "workspace.automations.actions",
  "plugins.detail",
]);
export type ZCodeNativePluginWorkspaceSectionSlot = z.infer<
  typeof zcodeNativePluginWorkspaceSectionSlotSchema
>;
const slot = zcodeNativePluginWorkspaceSectionSlotSchema.optional();
const listWithNavigation = z.strictObject({ kind: z.literal("listWithNavigation"), workspace });
const settingsPageViewId = z.string().min(1).max(256);
const listSettingsPages = z.strictObject({ kind: z.literal("listSettingsPages"), workspace, installedPluginId });
const openSettingsPage = z.strictObject({
  kind: z.literal("openSettingsPage"), workspace, installedPluginId, contributionId, viewId: settingsPageViewId,
});
const configureSettingsPage = z.strictObject({
  kind: z.literal("configureSettingsPage"), workspace, instanceId,
  scope: z.enum(["user", "workspace"]),
  options: z.record(z.string().min(1), z.union([z.string(), z.number(), z.boolean()])),
  clearOptionKeys: z.array(z.string().min(1)).optional(),
  credentialOptionKeys: z.array(z.string().min(1)).optional(),
});
const pageControlOperations = [
  z.strictObject({ kind: z.literal("list"), workspace }),
  z.strictObject({ kind: z.literal("open"), workspace, pluginId, contributionId }),
  z.strictObject({ kind: z.literal("close"), workspace, instanceId }),
  z.strictObject({
    kind: z.literal("listSections"),
    workspace,
    pluginId: pluginId.optional(),
    slot,
    installedPluginId: installedPluginId.optional(),
  }),
  z.strictObject({
    kind: z.literal("openSection"),
    workspace,
    pluginId,
    contributionId,
    slot,
    installedPluginId: installedPluginId.optional(),
    sessionId: sessionId.optional(),
    memberId: memberId.optional(),
  }),
  z.strictObject({
    kind: z.literal("invokeSection"),
    workspace,
    instanceId,
    actionId: contributionId,
    commandId: z.string().regex(/^[0-9a-f]{32}$/),
    input: z.json().optional(),
  }),
  /**
   * 复制文本的活体复核（task 4.6）：显示确认条之前的只读控制操作。
   *
   * 只带“哪一个实例”，不带令牌、文本、路径、设备或第二份身份；连接身份由 Host 侧端口给出。
   * 回执只有授权布尔值，不隐含签发、换代或消费。
   */
  z.strictObject({ kind: z.literal("recheckCopyText"), workspace, instanceId }),
  listWithNavigation,
  listSettingsPages,
  openSettingsPage,
  configureSettingsPage,
] as const;

function hasSectionListTarget(value: {
  kind: string;
  pluginId?: string | undefined;
  slot?: string | undefined;
}) {
  return (
    value.kind !== "listSections" || (value.pluginId === undefined) !== (value.slot === undefined)
  );
}

/** 选中会话只属于 `session.row`：别的槽位、独立页面与其余操作带上它都是无效目标。 */
function hasSectionSessionTarget(value: {
  kind: string;
  slot?: string | undefined;
  sessionId?: string | undefined;
}) {
  return (
    value.sessionId === undefined || (value.kind === "openSection" && value.slot === "session.row")
  );
}

/** 选中成员只属于 `project.menu`：别的槽位、独立页面与其余操作带上它都是无效目标。 */
function hasSectionMemberTarget(value: {
  kind: string;
  slot?: string | undefined;
  memberId?: string | undefined;
}) {
  return (
    value.memberId === undefined || (value.kind === "openSection" && value.slot === "project.menu")
  );
}

/**
 * 已安装插件目标只属于 `plugins.detail` 的列举与打开，且在该槽位上必须出现：
 * 缺目标会把所有已安装插件的详情区块混在一起，因此按无效帧拒绝。打开时贡献只能属于该目标插件。
 */
function hasInstalledPluginTarget(value: {
  kind: string;
  pluginId?: string | undefined;
  slot?: string | undefined;
  installedPluginId?: string | undefined;
}) {
  if (value.kind === "listSettingsPages" || value.kind === "openSettingsPage") {
    return value.installedPluginId !== undefined;
  }
  const detailSlot =
    (value.kind === "listSections" || value.kind === "openSection") &&
    value.slot === "plugins.detail";
  if (!detailSlot) return value.installedPluginId === undefined;
  return (
    value.installedPluginId !== undefined &&
    (value.kind !== "openSection" || value.pluginId === value.installedPluginId)
  );
}

/** Trusted application control target. Connection identity is supplied by the Host. */
export const zcodeNativePluginPageTargetSchema = z
  .discriminatedUnion("kind", pageControlOperations)
  .refine(hasSectionListTarget, "Choose a settings plugin or a workspace slot")
  .refine(hasSectionSessionTarget, "Choose the session row for a selected session")
  .refine(hasSectionMemberTarget, "Choose the project menu for a selected member")
  .refine(hasInstalledPluginTarget, "Choose the installed plugin for its detail section");
export type ZCodeNativePluginPageTarget = z.infer<typeof zcodeNativePluginPageTargetSchema>;

export const zcodeNativePluginPageReadSchema = z.strictObject({
  kind: z.literal("read"),
  instanceId,
  token,
  relativePath,
});
export type ZCodeNativePluginPageRead = z.infer<typeof zcodeNativePluginPageReadSchema>;

const connection = z.strictObject({
  connectionAttachmentId: z.string().min(1).max(512),
  connectionGeneration: generation,
});

const sequence = z.number().int().positive();
const pageSettingsTargetShape = { ...connection.shape, workspace, instanceId };

/** Private Host-to-CLI settings delivery commands for an existing page instance. */
export const zcodeNativePluginPageSettingsParamsSchema = z.discriminatedUnion("action", [
  z.strictObject({ ...pageSettingsTargetShape, action: z.literal("subscribe") }),
  z.strictObject({
    ...pageSettingsTargetShape,
    action: z.literal("offer"),
    event: pluginHostPreferencesEventSchema,
  }),
  z.strictObject({ ...pageSettingsTargetShape, action: z.literal("ack"), sequence }),
  z.strictObject({ ...pageSettingsTargetShape, action: z.literal("release") }),
]);
export type ZCodeNativePluginPageSettingsParams = z.infer<
  typeof zcodeNativePluginPageSettingsParamsSchema
>;

export const zcodeNativePluginPageSettingsDeliverySchema = z.strictObject({
  status: z.literal("delivery"),
  sequence,
  payload: pluginHostPreferencesEventSchema,
});
export type ZCodeNativePluginPageSettingsDelivery = z.infer<
  typeof zcodeNativePluginPageSettingsDeliverySchema
>;

export const zcodeNativePluginPageSettingsResultSchema = z.discriminatedUnion("status", [
  zcodeNativePluginPageSettingsDeliverySchema,
  z.strictObject({ status: z.literal("subscribed") }),
  z.strictObject({ status: z.literal("idle") }),
  z.strictObject({ status: z.literal("unavailable") }),
]);
export type ZCodeNativePluginPageSettingsResult = z.infer<
  typeof zcodeNativePluginPageSettingsResultSchema
>;

export const zcodeNativePluginPageSettingsTargetSchema = z.discriminatedUnion("action", [
  z.strictObject({ instanceId, action: z.literal("subscribe") }),
  z.strictObject({ instanceId, action: z.literal("ack"), sequence }),
  z.strictObject({ instanceId, action: z.literal("release") }),
]);
export type ZCodeNativePluginPageSettingsTarget = z.infer<
  typeof zcodeNativePluginPageSettingsTargetSchema
>;

/** Private Host-to-CLI frames, not part of the plugin bridge or replayable streams. */
export const zcodeNativePluginPageParamsSchema = z
  .discriminatedUnion("kind", [
    pageControlOperations[0].extend(connection.shape),
    pageControlOperations[1].extend(connection.shape),
    pageControlOperations[2].extend(connection.shape),
    pageControlOperations[3].extend(connection.shape),
    pageControlOperations[4].extend({
      ...connection.shape,
      hostPreferencesWrite: z.literal(true).optional(),
    }),
    pageControlOperations[5].extend(connection.shape),
    pageControlOperations[6].extend(connection.shape),
    listWithNavigation.extend(connection.shape),
    listSettingsPages.extend(connection.shape),
    openSettingsPage.extend(connection.shape),
    configureSettingsPage.extend(connection.shape),
    zcodeNativePluginPageReadSchema,
  ])
  .refine(
    (value) =>
      hasSectionListTarget(value) &&
      hasSectionSessionTarget(value) &&
      hasSectionMemberTarget(value) &&
      (value.kind !== "openSection" || !value.slot || !value.hostPreferencesWrite),
    "Invalid section target",
  );
export type ZCodeNativePluginPageParams = z.infer<typeof zcodeNativePluginPageParamsSchema>;

const title = z.string().min(1).max(200);
const listing = z.strictObject({ pluginId, contributionId, title });
const navigationEntry = z.strictObject({
  slot: z.enum(["app.navigation", "workspace.navigation"]),
  pluginId,
  contributionId,
  pageContributionId: contributionId,
  title,
});
export type ZCodeNativePluginPageNavigationEntry = z.infer<typeof navigationEntry>;
/**
 * `open` 回执里可宣告的受控平台意图（task 4.6）。三个意图各自独立投影，只在
 * 「该贡献自己声明 + 目录可用 + 逐目标已授予」时由 CLI 给出；省略字段表示不宣告任何意图。
 * 顺序由 CLI 固定（`copy-text` 在前），重复值没有意义，按畸形拒绝。
 */
const pageScopedPlatformIntents = z
  .array(z.enum(["copy-text", "select-file", "open-workspace-file"]))
  .min(1)
  .max(3)
  .refine((values) => new Set(values).size === values.length)
  .optional();
const pageInstance = z.strictObject({ pluginId, contributionId, instanceId, generation, token, entry: relativePath });
const pageControlResults = [
  z.strictObject({
    status: z.literal("listed"),
    pages: z.array(listing).max(NATIVE_PLUGIN_PAGE_MAX_LISTED),
  }),
  z.strictObject({
    status: z.literal("opened"),
    instance: pageInstance.extend({ scopedPlatformIntents: pageScopedPlatformIntents }),
  }),
  z.strictObject({
    status: z.literal("listedSettingsPages"),
    pages: z.array(listing.extend({ viewId: settingsPageViewId })).max(NATIVE_PLUGIN_PAGE_MAX_LISTED),
  }),
  z.strictObject({
    status: z.literal("openedSettingsPage"),
    instance: pageInstance.extend({ viewId: settingsPageViewId }),
  }),
  z.strictObject({ status: z.literal("saved") }),
  z.strictObject({ status: z.literal("closed") }),
  z.strictObject({
    status: z.literal("listedSections"),
    sections: z.array(listing).max(NATIVE_PLUGIN_PAGE_MAX_LISTED),
  }),
  z.strictObject({
    status: z.literal("openedSection"),
    instance: listing.extend({
      instanceId,
      generation,
      view: z.json(),
      actionIds: z.array(contributionId).max(32),
      allowedActions: z.array(contributionId).max(32),
      settingsEvents: z.boolean(),
      /** 该实例的接纳额度已用尽：客户端只能显式重开，不自动重试。 */
      renewRequired: z.literal(true).optional(),
    }),
  }),
  z.strictObject({
    status: z.literal("sectionAction"),
    outcome: z.enum(["ok", "rejected", "error"]),
    /** 本条回执之后该实例不再执行动作（含第 64 次真实动作的结果）。 */
    renewRequired: z.literal(true).optional(),
    /**
     * 直接写帧（会话行单会话写）的有界回执：只在这次动作确实派发过领域写时出现。
     * `stale` 表示领域跑过但没有清除（已读 CAS 未命中）；`unknown` 表示已派发但终态不明（超时、
     * 写后才撤权/换代）；两者都不是第二种成功，也不该重试。
     */
    receipt: z.strictObject({ status: z.enum(["ok", "stale", "unknown"]) }).optional(),
  }),
  /** 复制文本复核回执：只有布尔结论，没有原因码、绑定、令牌或实例句柄。 */
  z.strictObject({ status: z.literal("copyTextRecheck"), authorized: z.boolean() }),
  // 独立回执：旧客户端严格解析 `listed`，不能在该回执中追加导航字段。
  z.strictObject({
    status: z.literal("listedWithNavigation"),
    pages: z.array(listing).max(NATIVE_PLUGIN_PAGE_MAX_LISTED),
    navigationEntries: z.array(navigationEntry).max(NATIVE_PLUGIN_PAGE_MAX_NAVIGATION_ENTRIES),
  }),
] as const;

export const ZCODE_NATIVE_PLUGIN_PAGE_CONTROL_STATUS = {
  list: "listed",
  listWithNavigation: "listedWithNavigation",
  listSettingsPages: "listedSettingsPages",
  openSettingsPage: "openedSettingsPage",
  configureSettingsPage: "saved",
  open: "opened",
  close: "closed",
  listSections: "listedSections",
  openSection: "openedSection",
  invokeSection: "sectionAction",
  recheckCopyText: "copyTextRecheck",
} as const satisfies Record<ZCodeNativePluginPageTarget["kind"], string>;

export const zcodeNativePluginPageControlResultSchema = z.discriminatedUnion(
  "status",
  pageControlResults,
);
export type ZCodeNativePluginPageControlResult = z.infer<
  typeof zcodeNativePluginPageControlResultSchema
>;

export const zcodeNativePluginPageResultSchema = z.discriminatedUnion("status", [
  ...pageControlResults,
  z
    .strictObject({
      status: z.literal("resource"),
      contentType: z
        .string()
        .regex(/^[a-z]+\/[a-z0-9.+-]+(?:; charset=utf-8)?$/)
        .max(80),
      contentLength: z.number().int().min(0).max(NATIVE_PLUGIN_PAGE_MAX_BYTES),
      base64: z.base64().max(Math.ceil(NATIVE_PLUGIN_PAGE_MAX_BYTES / 3) * 4),
    })
    .refine(({ base64, contentLength }) => {
      const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
      return (base64.length / 4) * 3 - padding === contentLength;
    }),
]);
export type ZCodeNativePluginPageResult = z.infer<typeof zcodeNativePluginPageResultSchema>;
