import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { atomicWritePrivateTextFile } from "@picode/shared/node";

export const COMPACTION_MODEL_FILE = "picode-compaction.json";
export type CompactionModelSettings = { provider?: string; model?: string };
type Listener = (agentDir: string, settings: CompactionModelSettings) => void;
const listeners = new Set<Listener>();

export async function readCompactionModelSettings(
  agentDir: string,
): Promise<CompactionModelSettings> {
  let text: string;
  try {
    text = await readFile(join(agentDir, COMPACTION_MODEL_FILE), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
  const raw = JSON.parse(text) as CompactionModelSettings;
  const provider = typeof raw?.provider === "string" ? raw.provider.trim() : "";
  const model = typeof raw?.model === "string" ? raw.model.trim() : "";
  return provider && model ? { provider, model } : {};
}

export async function writeCompactionModelSettings(
  agentDir: string,
  input: { provider: string; model: string },
  modelExists: (provider: string, model: string) => boolean,
): Promise<void> {
  const provider = input.provider.trim();
  const model = input.model.trim();
  if (Boolean(provider) !== Boolean(model)) {
    throw new Error("Compaction provider and model must be set or cleared together");
  }
  if (provider && !modelExists(provider, model)) {
    throw new Error(`Compaction model not available: ${provider}/${model}`);
  }
  const settings: CompactionModelSettings = provider ? { provider, model } : {};
  // compact 可与设置保存并行，原子替换避免读到截断或半份 JSON。
  await atomicWritePrivateTextFile(
    join(agentDir, COMPACTION_MODEL_FILE),
    `${JSON.stringify(settings, null, 2)}\n`,
  );
  for (const listener of listeners) listener(resolve(agentDir), settings);
}

export async function notifyCompactionModelCatalogChanged(agentDir: string): Promise<void> {
  const settings = await readCompactionModelSettings(agentDir);
  for (const listener of listeners) listener(resolve(agentDir), settings);
}

export function subscribeCompactionModelSettings(
  agentDir: string,
  listener: (settings: CompactionModelSettings) => void,
): () => void {
  const key = resolve(agentDir);
  const onChange: Listener = (changedDir, settings) => {
    if (changedDir === key) listener(settings);
  };
  listeners.add(onChange);
  return () => {
    listeners.delete(onChange);
  };
}
