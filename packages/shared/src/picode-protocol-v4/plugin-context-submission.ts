import { z } from "zod";
import { pluginContextReceiptsSchema } from "../picode-protocol/native-plugin-context-reference.js";
export const pluginContextWireTextSchema = z.strictObject({
  format: z.literal("plugin-context-v1"),
  text: z.string(),
  receipts: pluginContextReceiptsSchema,
});
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
export function pluginContextInputText(text: string, receipts: readonly string[] | undefined) {
  return receipts?.length
    ? pluginContextWireTextSchema.parse({ format: "plugin-context-v1", text, receipts })
    : text;
}
/** Decode exclusively in V4 admission. An older Host cannot silently discard the selected context. */
export function normalizePluginContextSubmission(type: string, payload: unknown) {
  if (!object(payload) || (type !== "sendText" && type !== "createSession")) return payload;
  const isNew = type === "createSession",
    input = isNew ? payload.firstInput : payload;
  if (!object(input)) return payload;
  if (Object.hasOwn(input, "pluginContextReceipts")) return null;
  if (!object(input.text)) return payload;
  const p = pluginContextWireTextSchema.safeParse(input.text);
  if (!p.success) return payload;
  const result = { ...input, text: p.data.text, pluginContextReceipts: p.data.receipts };
  return isNew ? { ...payload, firstInput: result } : result;
}
