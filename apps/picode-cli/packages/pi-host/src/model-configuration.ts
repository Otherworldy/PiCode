import type { ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";

const ENTRY_TYPE = "picode.model-configuration";
const MAX_CONFIGURATION_LENGTH = 4096;

interface ModelConfiguration {
  providerId: string;
  modelId: string;
  configuration: string;
}

export function validModelConfiguration(value: unknown): value is string {
  if (typeof value !== "string" || !value || value.length > MAX_CONFIGURATION_LENGTH) return false;
  try {
    JSON.parse(value);
    return true;
  } catch {
    return false;
  }
}

export function getModelConfiguration(manager: SessionManager): ModelConfiguration | undefined {
  const branch = manager.getBranch();
  const selection = branch.findLast((entry) => entry.type === "model_change");
  if (!selection) return undefined;
  const entry = branch.findLast((entry) => {
    if (entry.type !== "custom" || entry.customType !== ENTRY_TYPE) return false;
    const data = entry.data as Partial<ModelConfiguration> | undefined;
    return data?.providerId === selection.provider && data.modelId === selection.modelId;
  });
  const data = entry?.type === "custom" ? (entry.data as ModelConfiguration) : undefined;
  return data && validModelConfiguration(data.configuration) ? data : undefined;
}

export function appendModelConfiguration(manager: SessionManager, data: ModelConfiguration): void {
  if (getModelConfiguration(manager)?.configuration !== data.configuration) {
    manager.appendCustomEntry(ENTRY_TYPE, data);
  }
}

export function configuredVirtualModel(runtime: ModelRuntime, providerId: string, modelId: string) {
  const model = runtime.getModel(providerId, modelId);
  return model?.api === "pi-virtual" ? model : undefined;
}

export function configuredModelUnavailable(providerId: string, modelId: string): Error {
  return Object.assign(new Error(`Configured model unavailable: ${providerId}/${modelId}`), {
    reasonCode: "model.notInRuntime",
  });
}
