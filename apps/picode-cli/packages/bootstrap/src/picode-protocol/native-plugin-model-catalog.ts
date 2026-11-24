import { listPiCatalog } from "@picode/pi-host";
import { z } from "zod";

const inputSchema = z.strictObject({});
const modelSchema = z.object({
  providerId: z.string().min(1).max(128),
  modelId: z.string().min(1).max(256),
  name: z.string().min(1).max(256).optional(),
  contextWindow: z.number().positive().int().optional(),
  thoughtLevels: z.array(z.enum(["off", "minimal", "low", "medium", "high", "xhigh", "max"])).max(16),
});
const MAX_MODELS = 100;

export function projectNativePluginModelCatalog(input: { models: readonly unknown[] }) {
  const models = input.models.flatMap((raw) => {
    const model = modelSchema.safeParse(raw);
    if (!model.success) return [];
    return [{ ...model.data, thoughtLevels: [...new Set(model.data.thoughtLevels)] }];
  });
  models.sort((left, right) =>
    left.providerId.localeCompare(right.providerId) || left.modelId.localeCompare(right.modelId),
  );
  return { models: models.slice(0, MAX_MODELS), truncated: models.length > MAX_MODELS };
}

export async function readNativePluginModelCatalog(raw: unknown, signal: AbortSignal) {
  inputSchema.parse(raw === undefined ? {} : raw);
  signal.throwIfAborted();
  const snapshot = await listPiCatalog();
  signal.throwIfAborted();
  return projectNativePluginModelCatalog(snapshot);
}
