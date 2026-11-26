import { z } from "zod";
import { pluginHostPreferencesEventSchema } from "../plugin-host-preferences.js";

const instanceId = z.string().min(1).max(128);
const generation = z.number().int().positive();
const sequence = z.number().int().positive();
const workspace = z.strictObject({
  workspacePath: z.string().min(1).max(4096),
  workspaceIdentity: z.string().min(1).max(4096).optional(),
  remoteSessionId: z.string().min(1).max(256).optional(),
});
const connection = z.strictObject({
  connectionAttachmentId: z.string().min(1).max(512),
  connectionGeneration: generation,
});
const pageSettingsTargetShape = { ...connection.shape, workspace, instanceId };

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
