import { z } from "zod";

const version = z.number().int().min(1).max(65535);
export const zcodeNativePluginApiQuerySchema = z.strictObject({
  kind: z.enum(["capability", "event"]),
  id: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/u),
  versions: z.array(version).min(1).max(8).refine(values => new Set(values).size === values.length),
});
export type ZCodeNativePluginApiQuery = z.infer<typeof zcodeNativePluginApiQuerySchema>;

export const zcodeNativePluginApiAvailabilitySchema = z.discriminatedUnion("status", [
  z.strictObject({ status: z.enum(["available", "not_granted", "gesture_required", "missing_target"]), version }),
  z.strictObject({ status: z.literal("unsupported_route"), version: version.optional() }),
  z.strictObject({ status: z.enum(["unknown", "unsupported_host", "unsupported_version", "stale_binding"]) }),
]);
export type ZCodeNativePluginApiAvailability = z.infer<typeof zcodeNativePluginApiAvailabilitySchema>;
