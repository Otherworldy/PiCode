import type { ReactNode } from "react";
import { NativePluginMessageActionsProvider } from "./NativePluginMessageActionsProvider.js";
import { NativePluginToolDetailProvider } from "./NativePluginToolDetailProvider.js";

/**
 * 会话级选中目标挂载点的边界组合：消息操作栏（`session.message.actions`）与工具附页
 * （`session.tool.detail`）。
 *
 * 两个扩展点都挂在真实行上、都需要「会话边界列举一次 + 行内手势冻结目标」，因此共用同一个
 * 会话边界。组合本身不读服务、不列举、不持有开合状态：每个 provider 各自按本扩展点的目录
 * 可用性与宿主上下文决定是否列举，互不放宽授权。
 */
export function NativePluginSessionTargetsProvider({
  children,
  remoteSessionId,
  sessionId,
  workspaceIdentity,
  workspacePath,
}: {
  children: ReactNode;
  remoteSessionId?: string | undefined;
  sessionId: string | null;
  workspaceIdentity?: string | undefined;
  workspacePath: string;
}) {
  return (
    <NativePluginToolDetailProvider
      remoteSessionId={remoteSessionId}
      sessionId={sessionId}
      workspaceIdentity={workspaceIdentity}
      workspacePath={workspacePath}
    >
      <NativePluginMessageActionsProvider
        remoteSessionId={remoteSessionId}
        sessionId={sessionId}
        workspaceIdentity={workspaceIdentity}
        workspacePath={workspacePath}
      >
        {children}
      </NativePluginMessageActionsProvider>
    </NativePluginToolDetailProvider>
  );
}
