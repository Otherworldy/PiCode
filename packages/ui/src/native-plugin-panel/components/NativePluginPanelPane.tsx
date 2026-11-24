import type { NativePluginPanelSidePaneTab } from "../contract.js";
import { useNativePluginPanelSnapshot } from "../hooks/useNativePluginPanel.js";
import { NativePluginPanelContent } from "./NativePluginPanelContent.js";

/**
 * 侧栏里的会话面板。挂载即按 tab 冻结的目标读取一次快照；
 * 目标来自 tab（会话 + 贡献），不含 attachment、代次或授权字段，
 * 因此重连后重新读取就是唯一的刷新路径。卸载时交还 runner 实例句柄。
 */
export function NativePluginPanelPane({ displayOnly, tab }: {
  displayOnly?: true;
  tab: NativePluginPanelSidePaneTab;
}) {
  const state = useNativePluginPanelSnapshot({
    contributionId: tab.contributionId,
    ...(displayOnly ? { displayOnly } : {}),
    enabled: true,
    pluginId: tab.pluginId,
    remoteSessionId: tab.remoteSessionId,
    sessionId: tab.parentSessionId,
    workspaceIdentity: tab.workspaceIdentity,
    workspacePath: tab.workspacePath,
  });
  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="native-plugin-panel-pane">
      <NativePluginPanelContent
        onInvoke={state.invoke}
        onReadHistory={state.readHistory}
        snapshot={state.snapshot}
        status={state.status}
      />
    </div>
  );
}
