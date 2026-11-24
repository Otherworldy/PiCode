import {
  activateSidePaneTab,
  encodeSidePaneTabIdPart,
  type WorkspaceSidePaneState,
} from "@/lib/workspaceSidePane.js";
import type {
  NativePluginPanelSidePaneTab,
  OpenNativePluginPanelSideTabRequest,
} from "../contract.js";

/** 同一工作区 + 会话 + 贡献只对应一个 tab：重复打开只激活，不叠加实例。 */
function buildNativePluginPanelSidePaneTabId(
  options: OpenNativePluginPanelSideTabRequest & { workspaceKey: string },
): string {
  return [
    "native-plugin-panel",
    encodeSidePaneTabIdPart(options.workspaceKey),
    encodeSidePaneTabIdPart(options.parentSessionId),
    encodeSidePaneTabIdPart(options.pluginId),
    encodeSidePaneTabIdPart(options.contributionId),
  ].join(":");
}

function createNativePluginPanelSidePaneTab(
  options: OpenNativePluginPanelSideTabRequest & { workspaceKey: string },
): NativePluginPanelSidePaneTab {
  return {
    id: buildNativePluginPanelSidePaneTabId(options),
    type: "native-plugin-panel",
    openedAt: Date.now(),
    workspaceKey: options.workspaceKey,
    workspacePath: options.workspacePath,
    ...(options.workspaceIdentity ? { workspaceIdentity: options.workspaceIdentity } : {}),
    ...(options.remoteSessionId ? { remoteSessionId: options.remoteSessionId } : {}),
    parentSessionId: options.parentSessionId,
    pluginId: options.pluginId,
    contributionId: options.contributionId,
    title: options.title,
  };
}

export function openNativePluginPanelSidePane(
  current: WorkspaceSidePaneState | null,
  options: OpenNativePluginPanelSideTabRequest & { workspaceKey: string },
): WorkspaceSidePaneState {
  const nextTab = createNativePluginPanelSidePaneTab(options);
  const existing = current?.tabs.find(
    (tab): tab is NativePluginPanelSidePaneTab =>
      tab.type === "native-plugin-panel" && tab.id === nextTab.id,
  );
  return activateSidePaneTab(current, existing ? { ...existing, title: nextTab.title } : nextTab);
}
