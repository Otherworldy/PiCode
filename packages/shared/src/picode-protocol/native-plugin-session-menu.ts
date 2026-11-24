import { z } from "zod";

export const NATIVE_PLUGIN_SESSION_MENU_LIMIT = 32;
const token = z.string().uuid();
const workspace = z.strictObject({
  workspacePath: z.string().min(1).max(4096),
  workspaceIdentity: z.string().trim().min(1).max(4096).optional(),
  remoteSessionId: z.string().min(1).max(256).optional(),
});
const target = workspace.extend({ sessionId: z.string().min(1).max(200) });
const pluginId = z.string().min(1).max(256);
const contributionId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/u);
const selector = z.strictObject({ pluginId, contributionId });
const installIdentity = z.string().regex(/^[a-f0-9]{64}$/u);
const title = z.string().min(1).max(200);
const entry = z.strictObject({ actionHandle: token, pluginId, title });
export const zcodeNativePluginSessionMenuRequestSchema = z.discriminatedUnion("kind", [
  z.strictObject({ version: z.literal(1), kind: z.literal("list"), target }),
  z.strictObject({
    version: z.literal(1),
    kind: z.literal("activate"),
    target,
    actionHandle: token,
  }),
]);
export const zcodeNativePluginSessionMenuReplySchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("listed"),
    entries: z.array(entry).max(NATIVE_PLUGIN_SESSION_MENU_LIMIT),
  }),
  z.strictObject({ kind: z.literal("details"), pluginId, installIdentity }),
]);
export const zcodeNativePluginSessionMenuCheckSchema = z.strictObject({
  version: z.literal(1),
  workspace,
  connectionAttachmentId: z.string().min(1).max(128),
  connectionGeneration: z.number().int().positive(),
  selector: selector.optional(),
});
export const zcodeNativePluginSessionMenuProofsSchema = z
  .array(
    z.strictObject({
      contributionId,
      grantEpoch: z.number().int().nonnegative(),
      hostId: token,
      installIdentity,
      pluginId,
      title,
    }),
  )
  .max(NATIVE_PLUGIN_SESSION_MENU_LIMIT);
export type ZCodeNativePluginSessionMenuSelector = z.infer<typeof selector>;
export type ZCodeNativePluginSessionMenuTarget = z.infer<typeof target>;
export type ZCodeNativePluginSessionMenuEntry = z.infer<typeof entry>;
export type ZCodeNativePluginSessionMenuProof = z.infer<
  typeof zcodeNativePluginSessionMenuProofsSchema
>[number];
export type ZCodeNativePluginSessionMenuDetails = { pluginId: string; installIdentity: string };
