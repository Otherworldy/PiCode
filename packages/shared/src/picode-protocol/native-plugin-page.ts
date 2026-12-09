import {pageResourceIntent,pageResourceResult} from "./native-plugin-resource-action.js";
import {interactionPageIntent,interactionPageReply} from "./native-plugin-tool-interaction.js";
import {pageDecisionIntent,pageDecisionResult} from "./native-plugin-decision.js";
import { z } from "zod";
import { zcodeNativePluginGuiSlotSchema } from "./native-plugin-gui.js";

import { zcodeNativePluginApiAvailabilitySchema, zcodeNativePluginApiQuerySchema } from "./native-plugin-api-availability.js";
export * from "./native-plugin-api-availability.js";
export * from "./native-plugin-page-settings.js";

export const NATIVE_PLUGIN_PAGE_MAX_BYTES = 4 * 1024 * 1024;
export const NATIVE_PLUGIN_PAGE_PREVIEW_MAX_BYTES = 2 * 1024 * 1024;
export const NATIVE_PLUGIN_PAGE_MAX_PATH_CHARS = 512;
export const NATIVE_PLUGIN_PAGE_MAX_LISTED = 32;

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
const sessionId = z.string().min(1).max(200);
const installedPluginId = z.string().trim().min(1).max(256);
const settingsPageViewId = z.string().min(1).max(256);

const listSettingsPages = z.strictObject({
  kind: z.literal("listSettingsPages"),
  workspace,
  installedPluginId,
});
const openSettingsPage = z.strictObject({
  kind: z.literal("openSettingsPage"),
  workspace,
  installedPluginId,
  contributionId,
  viewId: settingsPageViewId,
});
const configureSettingsPage = z.strictObject({
  kind: z.literal("configureSettingsPage"),
  workspace,
  instanceId,
  scope: z.enum(["user", "workspace"]),
  options: z.record(z.string().min(1), z.union([z.string(), z.number(), z.boolean()])),
  clearOptionKeys: z.array(z.string().min(1)).optional(),
  credentialOptionKeys: z.array(z.string().min(1)).optional(),
});

const pageResource=z.strictObject({kind:z.literal("pageResource"),workspace,instanceId,intent:pageResourceIntent});
const interactionPage=z.strictObject({kind:z.literal("interactionPage"),workspace,instanceId,intent:interactionPageIntent});
const decisionReview=z.strictObject({kind:z.literal("decisionReview"),workspace,instanceId,intent:pageDecisionIntent});
const queryApi = z.strictObject({ kind: z.literal("queryApi"), workspace, instanceId, query: zcodeNativePluginApiQuerySchema });

const pageControlOperations = [
  z.strictObject({ kind: z.literal("list"), workspace }),
  z.strictObject({
    kind: z.literal("open"),
    workspace,
    pluginId,
    contributionId,
    slot: zcodeNativePluginGuiSlotSchema.optional(),
    sessionId: sessionId.optional(), interactionId:z.string().regex(/^tiq_[a-f0-9-]{36}$/).optional(),
  }),
  z.strictObject({ kind: z.literal("close"), workspace, instanceId }),
  z.strictObject({ kind: z.literal("recheckCopyText"), workspace, instanceId }),
  z.strictObject({
    kind: z.literal("registerUntrustedHtmlPreview"),
    workspace,
    instanceId,
    html: z.string().min(1).max(NATIVE_PLUGIN_PAGE_PREVIEW_MAX_BYTES),
  }),
  listSettingsPages,
  openSettingsPage,
  configureSettingsPage,
  queryApi,decisionReview,pageResource,interactionPage,
] as const;

export const zcodeNativePluginPageTargetSchema = z.discriminatedUnion("kind", pageControlOperations);
export type ZCodeNativePluginPageTarget = z.infer<typeof zcodeNativePluginPageTargetSchema>;

export const zcodeNativePluginPageReadSchema = z.strictObject({
  kind: z.literal("read"),
  instanceId,
  token,
  relativePath,
});
export type ZCodeNativePluginPageRead = z.infer<typeof zcodeNativePluginPageReadSchema>;

export const zcodeNativePluginPageReadPreviewSchema = z.strictObject({
  kind: z.literal("readPreview"),
  instanceId,
  token,
  asset: z.enum(["doc", "bridge"]),
});
export type ZCodeNativePluginPageReadPreview = z.infer<
  typeof zcodeNativePluginPageReadPreviewSchema
>;

const connection = z.strictObject({
  connectionAttachmentId: z.string().min(1).max(512),
  connectionGeneration: generation,
});

/** Separate read-only method so a legacy Host never receives a new page-control operation. */
export const zcodeNativePluginPageQueryApiParamsSchema = queryApi.extend(connection.shape);
export type ZCodeNativePluginPageQueryApiParams = z.infer<typeof zcodeNativePluginPageQueryApiParamsSchema>;
export const zcodeNativePluginPageQueryApiResultSchema = z.strictObject({
  status: z.literal("apiAvailability"), availability: zcodeNativePluginApiAvailabilitySchema,
});

/** Private Host-to-CLI frames for isolated page resource delivery and settings persistence. */
export const zcodeNativePluginPageParamsSchema = z.discriminatedUnion("kind", [
  pageControlOperations[0].extend(connection.shape),
  pageControlOperations[1].extend(connection.shape),
  pageControlOperations[2].extend(connection.shape),
  pageControlOperations[3].extend(connection.shape),
  pageControlOperations[4].extend(connection.shape),
  listSettingsPages.extend(connection.shape),
  openSettingsPage.extend(connection.shape),
  configureSettingsPage.extend(connection.shape),
  pageResource.extend(connection.shape),decisionReview.extend(connection.shape),interactionPage.extend(connection.shape),
  zcodeNativePluginPageReadSchema,
  zcodeNativePluginPageReadPreviewSchema,
]);
export type ZCodeNativePluginPageParams = z.infer<typeof zcodeNativePluginPageParamsSchema>;

const title = z.string().min(1).max(200);
const listing = z.strictObject({ pluginId, contributionId, title });
const pageScopedPlatformIntents = z
  .array(z.enum(["copy-text", "select-file", "open-workspace-file", "untrusted-html-preview"]))
  .min(1)
  .max(4)
  .refine((values) => new Set(values).size === values.length)
  .optional();
const pageInstance = z.strictObject({
  pluginId,
  contributionId,
  instanceId,
  generation,
  token,
  entry: relativePath,
  previewBridgeToken: token.optional(),
});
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
  z.strictObject({ status: z.literal("copyTextRecheck"), authorized: z.boolean() }),
  zcodeNativePluginPageQueryApiResultSchema,
  pageResourceResult,pageDecisionResult,z.strictObject({status:z.literal("interactionPage"),reply:interactionPageReply}),
  z.strictObject({
    status: z.literal("previewRegistered"),
    previewToken: token,
    generation,
    bridgeAssetAvailable: z.boolean(),
  }),
] as const;

export const ZCODE_NATIVE_PLUGIN_PAGE_CONTROL_STATUS = {
  list: "listed",
  listSettingsPages: "listedSettingsPages",
  openSettingsPage: "openedSettingsPage",
  configureSettingsPage: "saved",
  interactionPage:"interactionPage",pageResource:"pageResource",decisionReview:"decisionReview",
  open: "opened",
  close: "closed",
  recheckCopyText: "copyTextRecheck",
  queryApi: "apiAvailability",
  registerUntrustedHtmlPreview: "previewRegistered",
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
  z.strictObject({ status: z.literal("previewGone") }),
  z
    .strictObject({
      status: z.literal("resource"),
      contentType: z
        .string()
        .regex(/^[a-z]+\/[a-z0-9.+-]+(?:; charset=utf-8)?$/)
        .max(80),
      contentLength: z.number().int().min(0).max(NATIVE_PLUGIN_PAGE_MAX_BYTES),
      base64: z.base64().max(Math.ceil(NATIVE_PLUGIN_PAGE_MAX_BYTES / 3) * 4),
      allowUntrustedHtmlPreview: z.boolean().optional(),
    })
    .refine(({ base64, contentLength }) => {
      const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
      return (base64.length / 4) * 3 - padding === contentLength;
    }),
]);
export type ZCodeNativePluginPageResult = z.infer<typeof zcodeNativePluginPageResultSchema>;
