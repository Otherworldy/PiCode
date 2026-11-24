import { useOpenNativePluginPanel } from "../adapters/NativePluginPanelProvider.js";
import { useNativePluginPanelList } from "../hooks/useNativePluginPanel.js";
import { NativePluginPanelLauncherList } from "./NativePluginPanelLauncherList.js";

export interface NativePluginPanelLauncherItemsProps {
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
  /** 面板是会话级贡献；草稿态（null）不显示入口。 */
  sessionId: string | null;
  /** 与"打开标签页"其它按钮同一套样式，由 AnimatedSidePanePanel 传入。 */
  itemClassName: string;
}

/**
 * 会话面板入口：只在当前会话有贡献时出现。开合属于本客户端，
 * 点击只把该贡献打开到自己的侧栏，不产生任何动作调用。
 */
export function NativePluginPanelLauncherItems(props: NativePluginPanelLauncherItemsProps) {
  const openPanel = useOpenNativePluginPanel();
  const list = useNativePluginPanelList({
    enabled: openPanel !== undefined,
    remoteSessionId: props.remoteSessionId,
    sessionId: props.sessionId,
    workspaceIdentity: props.workspaceIdentity,
    workspacePath: props.workspacePath,
  });
  if (!openPanel || props.sessionId === null) return null;
  const sessionId = props.sessionId;
  return (
    <NativePluginPanelLauncherList
      itemClassName={props.itemClassName}
      panels={list.panels}
      onOpen={(panel) =>
        openPanel({
          contributionId: panel.contributionId,
          parentSessionId: sessionId,
          pluginId: panel.pluginId,
          title: panel.title,
          workspacePath: props.workspacePath,
          ...(props.workspaceIdentity ? { workspaceIdentity: props.workspaceIdentity } : {}),
          ...(props.remoteSessionId ? { remoteSessionId: props.remoteSessionId } : {}),
        })
      }
    />
  );
}
