import { z } from "zod";
import {
  guiId,
  guiContributionId,
  zcodeNativePluginGuiWorkspaceSchema as workspace,
} from "./native-plugin-gui-target.js";

const id = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:/@-]*$/u);
const label = z.string().trim().min(1).max(200);
const version = z.string().min(1).max(128);
export const pluginContextCandidatesSchema = z.strictObject({
  items: z
    .array(z.strictObject({ id, label, description: z.string().max(256).optional() }))
    .max(32)
    .refine((items) => new Set(items.map((r) => r.id)).size === items.length),
});
export const pluginContextPreviewSchema = z.strictObject({
  id,
  label,
  version,
  content: z
    .string()
    .min(1)
    .max(8192)
    .refine((s) => new TextEncoder().encode(s).byteLength <= 8192),
});
const scopeBinding = z.discriminatedUnion("scope", [
  z.strictObject({ scope: z.literal("workspace"), workspaceKey: z.string().min(1).max(4096) }),
  z.strictObject({
    scope: z.literal("session"),
    workspaceKey: z.string().min(1).max(4096),
    sessionId: guiId,
  }),
]);
export const pluginContextReferenceSchema = z.strictObject({
  format: z.literal(1),
  pluginId: guiId,
  contributionId: guiContributionId,
  viewId: guiId,
  target: scopeBinding,
  preview: pluginContextPreviewSchema,
});
export type PluginContextReference = z.infer<typeof pluginContextReferenceSchema>;
export const pluginContextChoiceSchema = z.strictObject({
  reference: pluginContextReferenceSchema,
  receipt: z.uuid(),
});
export type PluginContextChoice = z.infer<typeof pluginContextChoiceSchema>;
export const pluginContextReceiptsSchema = z
  .array(z.uuid())
  .min(1)
  .max(4)
  .refine((x) => new Set(x).size === x.length);
export const pluginContextSnapshotsSchema = z.array(pluginContextReferenceSchema).min(1).max(4);
export const authorizeContextInputSchema = z.strictObject({
  kind: z.literal("authorizeContextInput"),
  workspace,
  sessionId: guiId.nullable(),
  commandId: guiId,
  clientId: guiId,
  type: z.enum(["sendText", "createSession"]),
  text: z.string(),
  receipts: pluginContextReceiptsSchema,
});
export const listContextProvidersSchema = z.strictObject({
  kind: z.literal("listContextProviders"),
  format: z.literal(1),
  workspace,
  sessionId: guiId.optional(),
});
export const queryContextReferenceSchema = z.strictObject({
  kind: z.literal("queryContextReference"),
  format: z.literal(1),
  workspace,
  sessionId: guiId.optional(),
  pluginId: guiId,
  contributionId: guiContributionId,
  viewId: guiId,
  input: z.discriminatedUnion("step", [
    z.strictObject({ step: z.literal("search"), query: z.string().max(256) }),
    z.strictObject({ step: z.literal("preview"), id, version: version.optional() }),
  ]),
});
export type PluginContextQuery = z.infer<typeof queryContextReferenceSchema>;
export const contextReferenceResultSchema = z.strictObject({
  status: z.literal("contextReference"),
  response: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("candidates"), ...pluginContextCandidatesSchema.shape }),
    z.strictObject({
      kind: z.literal("preview"),
      reference: pluginContextReferenceSchema,
      receipt: z.uuid(),
    }),
    z.strictObject({
      kind: z.literal("unavailable"),
      reason: z.enum(["unavailable", "stale_binding", "changed", "invalid_result", "not_granted"]),
    }),
  ]),
});
export type PluginContextResponse = z.infer<typeof contextReferenceResultSchema>["response"];
