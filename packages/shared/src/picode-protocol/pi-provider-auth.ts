import { z } from "zod";
import { zcodeWorkspaceRefSchema } from "../picode-protocol-legacy-types.js";

const id = z.string().trim().min(1);
const scope = { attachmentId: id, workspace: zcodeWorkspaceRefSchema };
const operation = { ...scope, operationId: id };
const request = { ...operation, requestId: id };

export const zcodePiProviderAuthParamsSchema = z.discriminatedUnion("action", [
  z.strictObject({ ...scope, action: z.literal("list") }),
  z.strictObject({ ...scope, action: z.literal("start"), providerId: id }),
  z.strictObject({ ...operation, action: z.literal("activate") }),
  z.strictObject({ ...request, action: z.literal("answer"), answer: z.string() }),
  z.strictObject({ ...operation, action: z.literal("cancel") }),
  z.strictObject({ ...scope, action: z.literal("logout"), providerId: id }),
  z.strictObject({ attachmentId: id, action: z.literal("detach") }),
]);
export type ZCodePiProviderAuthParams = z.infer<typeof zcodePiProviderAuthParamsSchema>;

const credentialType = z.enum(["api_key", "oauth"]);
export const zcodePiProviderAuthStatusSchema = z.strictObject({
  providerId: id,
  name: z.string(),
  methods: z.array(z.strictObject({ type: credentialType, name: z.string() })),
  configured: z.boolean(),
  storedCredential: credentialType.nullable(),
});
export type ZCodePiProviderAuthStatus = z.infer<typeof zcodePiProviderAuthStatusSchema>;

const error = z.strictObject({
  status: z.literal("error"),
  code: z.enum([
    "busy",
    "local-only",
    "invalid-operation",
    "status-failed",
    "unsupported-provider",
    "stored-api-key",
    "no-stored-oauth",
    "unsupported-interaction",
    "login-failed",
    "logout-failed",
  ]),
});
const ok = z.strictObject({
  status: z.literal("ok"),
  provider: zcodePiProviderAuthStatusSchema.optional(),
  warning: z.literal("catalog-refresh-failed").optional(),
});
const cancelled = z.strictObject({ status: z.literal("cancelled") });
export const zcodePiProviderAuthListResultSchema = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("ok"), providers: z.array(zcodePiProviderAuthStatusSchema) }),
  error,
]);
export const zcodePiProviderAuthResultSchema = z.discriminatedUnion("status", [
  ok,
  cancelled,
  error,
  z.strictObject({ status: z.literal("accepted"), operationId: id }),
]);
export type ZCodePiProviderAuthResult = z.infer<typeof zcodePiProviderAuthResultSchema>;
export type ZCodePiProviderAuthListResult = z.infer<typeof zcodePiProviderAuthListResultSchema>;

const prompt = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal(["text", "secret", "manual_code"]),
    message: z.string(),
    placeholder: z.string().optional(),
  }),
  z.strictObject({
    type: z.literal("select"),
    message: z.string(),
    options: z.array(z.strictObject({ id, label: z.string(), description: z.string().optional() })),
  }),
]);
const notice = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("info"),
    message: z.string(),
    links: z.array(z.strictObject({ url: z.string(), label: z.string().optional() })).optional(),
  }),
  z.strictObject({
    type: z.literal("auth_url"),
    url: z.string(),
    instructions: z.string().optional(),
  }),
  z.strictObject({
    type: z.literal("device_code"),
    userCode: z.string(),
    verificationUri: z.string(),
    openBrowserOnConfirm: z.boolean().optional(),
    copyCodeOnConfirm: z.boolean().optional(),
    intervalSeconds: z.number().nonnegative().optional(),
    expiresInSeconds: z.number().nonnegative().optional(),
  }),
  z.strictObject({ type: z.literal("progress"), message: z.string() }),
]);
export const zcodePiProviderAuthEventSchema = z.discriminatedUnion("kind", [
  z.strictObject({ ...request, kind: z.literal("prompt"), prompt }),
  z.strictObject({ ...request, kind: z.literal("dismiss") }),
  z.strictObject({ ...operation, kind: z.literal("notice"), event: notice }),
  z.strictObject({
    ...operation,
    kind: z.literal("outcome"),
    result: z.discriminatedUnion("status", [ok, error, cancelled]),
  }),
]);
export type ZCodePiProviderAuthEvent = z.infer<typeof zcodePiProviderAuthEventSchema>;

type WithoutAttachment<T> = T extends unknown ? Omit<T, "attachmentId"> : never;
export type ZCodePiProviderAuthInput = WithoutAttachment<
  Exclude<ZCodePiProviderAuthParams, { action: "detach" }>
>;
export type ZCodePiProviderAuthViewEvent = WithoutAttachment<ZCodePiProviderAuthEvent>;
