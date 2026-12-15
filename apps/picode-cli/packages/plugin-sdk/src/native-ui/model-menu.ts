import { isRecord } from "../validation.js";

export interface PluginUiModelMenuContext {
  selected: {
    providerId: string;
    modelId: string;
    options?: { reasoningLevel?: string; pluginConfiguration?: string };
  } | null;
  models: { providerId: string; modelId: string; label: string; thoughtLevels?: string[] }[];
}

/** Return this data from a successful `session.composer.modelMenu` or `session.composer.modelPopup` action to select a catalog model. */
export interface PluginUiModelMenuSelection {
  kind: "selectModel";
  providerId: string;
  modelId: string;
  configuration?: string;
}

export function isPluginUiModelMenuSelection(value: unknown): value is PluginUiModelMenuSelection {
  return isRecord(value) &&
    value.kind === "selectModel" &&
    typeof value.providerId === "string" && value.providerId.trim().length > 0 &&
    typeof value.modelId === "string" && value.modelId.trim().length > 0 &&
    (value.configuration === undefined ||
      (typeof value.configuration === "string" && value.configuration.length > 0 && value.configuration.length <= 4096));
}
