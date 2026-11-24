import { createContext, useContext, useMemo, type ReactNode } from "react";
import { useOptionalServices } from "@/hooks/useServices.js";
import {
  isNativePluginSessionMountSupported,
  projectNativePluginSessionMountRefs,
  type NativePluginSessionMountRef,
} from "../domain/sessionSlot.js";
import { useNativePluginPanelList } from "../hooks/useNativePluginPanel.js";

/**
 * 会话消息操作栏的贡献投影（`session.message.actions`）
 * （见 docs/specs/picode-native-plugin-session-message-actions.md）。
 *
 * 列举是**会话级的一次读取**：这里在会话边界上列举一次，把本扩展点的贡献投影进 context，
 * 由每条消息的操作行复用。挂载点因此不会按消息条数各发一次请求，也不各自持有开合状态。
 *
 * 边界与既有的会话级 provider 一致：草稿态、没有宿主服务上下文或目录未宣告时都提供 `null`，
 * 消息行因此不渲染入口、不发请求。
 */
const NativePluginMessageActionEntriesContext = createContext<
  readonly NativePluginSessionMountRef[] | null
>(null);

/** 消息操作栏可复用的贡献；没有边界或边界不可用时为 `null`。 */
export function useNativePluginMessageActionEntries():
  | readonly NativePluginSessionMountRef[]
  | null {
  return useContext(NativePluginMessageActionEntriesContext);
}

interface NativePluginMessageActionsProviderProps {
  children: ReactNode;
  workspacePath: string;
  workspaceIdentity?: string | undefined;
  remoteSessionId?: string | undefined;
  /** 会话级扩展点：草稿态（null）不列举，也不提供任何入口。 */
  sessionId: string | null;
}

export function NativePluginMessageActionsProvider({
  children,
  remoteSessionId,
  sessionId,
  workspaceIdentity,
  workspacePath,
}: NativePluginMessageActionsProviderProps) {
  const services = useOptionalServices();
  if (!services || !sessionId || !isNativePluginSessionMountSupported("session.message.actions")) {
    return (
      <NativePluginMessageActionEntriesContext.Provider value={null}>
        {children}
      </NativePluginMessageActionEntriesContext.Provider>
    );
  }
  return (
    <ConnectedNativePluginMessageActions
      remoteSessionId={remoteSessionId}
      sessionId={sessionId}
      workspaceIdentity={workspaceIdentity}
      workspacePath={workspacePath}
    >
      {children}
    </ConnectedNativePluginMessageActions>
  );
}

function ConnectedNativePluginMessageActions({
  children,
  remoteSessionId,
  sessionId,
  workspaceIdentity,
  workspacePath,
}: {
  children: ReactNode;
  remoteSessionId?: string | undefined;
  sessionId: string;
  workspaceIdentity?: string | undefined;
  workspacePath: string;
}) {
  const list = useNativePluginPanelList({
    enabled: true,
    remoteSessionId,
    sessionId,
    slot: "session.message.actions",
    workspaceIdentity,
    workspacePath,
  });
  // 依赖列举结果而不是每次渲染新建数组：消息行是 memo 的，入口引用要稳定。
  const entries = useMemo(
    () =>
      projectNativePluginSessionMountRefs({
        panels: list.panels,
        slot: "session.message.actions",
      }),
    [list.panels],
  );
  return (
    <NativePluginMessageActionEntriesContext.Provider value={entries}>
      {children}
    </NativePluginMessageActionEntriesContext.Provider>
  );
}
