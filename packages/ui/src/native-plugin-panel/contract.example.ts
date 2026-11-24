import type { NativePluginPanelSnapshot } from "./contract.js";

export const exampleStaticPanel: NativePluginPanelSnapshot = {
  panel: { pluginId: "demo@picode-local", contributionId: "summary", title: "Summary" },
  view: { type: "text", text: "Ready" },
  actionIds: [],
  runner: null,
};

/** 按需 runner 面板：只把本次快照授权的动作交给渲染器。 */
export const exampleRunnerPanel: NativePluginPanelSnapshot = {
  panel: { pluginId: "demo@picode-local", contributionId: "deploy", title: "Deployment" },
  view: { type: "button", action: "deploy", title: "Deploy" },
  actionIds: ["deploy", "refresh"],
  runner: { enabledActionIds: ["deploy"], instanceId: "panel-instance-1" },
};
