import { isRemoteWorkspaceIdentity, type ZCodeTaskMeta } from "@picode/shared";
import type { NativePluginPanelRef, NativePluginSessionPanelTarget } from "../contract.js";

/**
 * 任务行菜单的会话面板目标：只取手势当下可见的字段。
 * 空白身份／远端连接／标题不写进目标，避免把 `"  "` 当成一个可用作用域。
 */
export function buildNativePluginSessionPanelTarget(
  task: Pick<ZCodeTaskMeta, "taskId" | "title" | "workspacePath" | "workspaceIdentity">,
  remoteSessionId?: string | null,
): NativePluginSessionPanelTarget {
  const workspaceIdentity = task.workspaceIdentity?.trim();
  const remoteId = remoteSessionId?.trim();
  const title = task.title?.trim();
  return {
    sessionId: task.taskId,
    workspacePath: task.workspacePath,
    ...(workspaceIdentity ? { workspaceIdentity } : {}),
    ...(remoteId ? { remoteSessionId: remoteId } : {}),
    ...(title ? { title } : {}),
  };
}

/**
 * 本机 Host 的唯一可用范围判定：会话面板端口对远端连接与远端身份一律 `unsupported-scope`，
 * 菜单入口与读取 hook 共用这一条规则，界面不各自复制 local/remote 判断。
 */
export function isNativePluginSessionPanelScopeSupported(
  target: { remoteSessionId?: string | null; workspaceIdentity?: string | null },
): boolean {
  if (target.remoteSessionId?.trim()) return false;
  return !isRemoteWorkspaceIdentity(target.workspaceIdentity?.trim() ?? "");
}

/** 选择键同时含插件与贡献：贡献 ID 只在一个插件内唯一。 */
export function buildNativePluginSessionPanelKey(
  panel: Pick<NativePluginPanelRef, "contributionId" | "pluginId">,
): string {
  return `${panel.pluginId}\u0000${panel.contributionId}`;
}

/** 选中项消失时等待下一次手势。 */
export function resolveNativePluginSessionPanelRef(
  panels: readonly NativePluginPanelRef[],
  selectedKey: string | null,
): NativePluginPanelRef | null {
  return panels.find((panel) => buildNativePluginSessionPanelKey(panel) === selectedKey) ?? null;
}
