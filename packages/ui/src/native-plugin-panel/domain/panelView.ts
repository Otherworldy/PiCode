import { parsePluginUiView, type PluginUiNode } from "@picode/plugin-sdk";

/** 动作 ID 仅用于校验声明引用，不会授权触发。 */
export function parseNativePluginPanelView(input: {
  viewJson: string;
  actionIds: readonly string[];
}): PluginUiNode | null {
  try {
    return parsePluginUiView(JSON.parse(input.viewJson), input.actionIds);
  } catch {
    return null;
  }
}
