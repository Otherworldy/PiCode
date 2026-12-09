import { z } from "zod";

/** Plugin payloads carry opaque, typed locators. Identity and grants come only from Host binding. */
const version = z.literal(1);
const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
const ref = (prefix: string) => z.string().regex(new RegExp("^" + prefix + "_" + uuid + "$", "u"));
const sessionRef = ref("ps"),
  executionRef = ref("px"),
  resultRef = ref("pr");
const seq = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const key = z.uuidv7();
const textBytes = (bytes: number) =>
  z
    .string()
    .max(bytes)
    .refine((s) => new TextEncoder().encode(s).length <= bytes);
export const PLUGIN_EXECUTION_KEY_TTL_MS = 86_400_000;
const MAX_CLOCK_LEAD_MS = 60_000;
export function pluginExecutionKeyWindow(value: string, now: number) {
  const parsed = key.safeParse(value);
  if (!parsed.success) return { error: "invalid_request" } as const;
  const issuedAt = parseInt(value.replaceAll("-", "").slice(0, 12), 16);
  if (issuedAt > now + MAX_CLOCK_LEAD_MS) return { error: "invalid_request" } as const;
  const expiresAt = issuedAt + PLUGIN_EXECUTION_KEY_TTL_MS;
  return expiresAt <= now ? ({ error: "expired" } as const) : ({ expiresAt } as const);
}
const cursor = z.strictObject({ executionRef, sequence: seq });
export const pluginExecutionRequestSchema = z.discriminatedUnion("op", [
  z.strictObject({ version, op: z.literal("create"), key }),
  z.strictObject({ version, op: z.literal("bind"), key }),
  z.strictObject({
    version,
    op: z.literal("submit"),
    sessionRef,
    key,
    text: textBytes(16_384).refine((t) => t.trim().length > 0 && !t.trimStart().startsWith("/")),
  }),
  z.strictObject({ version, op: z.literal("lookup"), sessionRef, key }),
  z.strictObject({ version, op: z.literal("get"), executionRef }),
  z.strictObject({ version, op: z.literal("changes"), executionRef, cursor }),
  z.strictObject({
    version,
    op: z.literal("wait"),
    executionRef,
    after: seq,
    timeoutMs: z.int().min(1).max(15_000),
  }),
  z.strictObject({ version, op: z.literal("result"), resultRef }),
  z.strictObject({ version, op: z.literal("cancel"), executionRef }),
]);
export type PluginExecutionRequest = z.infer<typeof pluginExecutionRequestSchema>;
export const pluginExecutionCapabilities = {
  create: "session.execution.create",
  bind: "session.execution.bind",
  submit: "session.execution.submit",
  lookup: "session.execution.read",
  get: "session.execution.read",
  changes: "session.execution.read",
  wait: "session.execution.read",
  result: "session.execution.read",
  cancel: "session.execution.cancel",
} as const;
export function parsePluginExecutionRequest(raw: unknown, granted: (id: string) => boolean) {
  if (
    raw &&
    typeof raw === "object" &&
    "version" in raw &&
    typeof raw.version === "number" &&
    raw.version !== 1
  )
    return { error: "unsupported_version" } as const;
  const parsed = pluginExecutionRequestSchema.safeParse(raw);
  if (!parsed.success) return { error: "invalid_request" } as const;
  return granted(pluginExecutionCapabilities[parsed.data.op])
    ? ({ request: parsed.data } as const)
    : ({ error: "not_granted" } as const);
}
const phase = z.enum([
  "queued",
  "running",
  "succeeded",
  "failed",
  "cancelled",
  "pending_verification",
]);
export const pluginExecutionSnapshotSchema = z.strictObject({
  executionRef,
  phase,
  sequence: seq,
  expiresAt: seq,
  cancelRequested: z.boolean(),
  resultRef: resultRef.optional(),
});
export type PluginExecutionSnapshot = z.infer<typeof pluginExecutionSnapshotSchema>;
export const pluginExecutionReplySchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("session"), sessionRef }),
  z.strictObject({ kind: z.literal("snapshot"), snapshot: pluginExecutionSnapshotSchema }),
  z.strictObject({
    kind: z.literal("changes"),
    reset: z.boolean(),
    cursor,
    items: z.array(pluginExecutionSnapshotSchema).max(32),
  }),
  z.strictObject({ kind: z.literal("output"), text: textBytes(16_384), truncated: z.boolean() }),
  z.strictObject({
    kind: z.literal("error"),
    code: z.enum([
      "unsupported_host",
      "unsupported_version",
      "invalid_request",
      "not_granted",
      "gesture_required",
      "stale_binding",
      "unavailable",
      "conflict",
      "expired",
      "pending_verification",
      "cannot_cancel",
      "wait_timeout",
      "limit",
    ]),
  }),
]);
export type PluginExecutionReply = z.infer<typeof pluginExecutionReplySchema>;
