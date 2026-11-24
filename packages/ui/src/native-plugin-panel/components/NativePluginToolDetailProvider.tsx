import { createContext, useContext, useMemo, type ReactNode } from "react";
import { useOptionalServices } from "@/hooks/useServices.js";
import {
  isNativePluginSessionMountSupported,
  projectNativePluginSessionMountRefs,
  type NativePluginSessionMountRef,
} from "../domain/sessionSlot.js";
import { useNativePluginPanelList } from "../hooks/useNativePluginPanel.js";

/**
 * 工具附页的贡献投影（`session.tool.detail`）
 * （见 docs/specs/picode-native-plugin-session-tool-detail.md）。
 *
 * 列举是**会话级的一次读取**：这里在会话边界上列举一次，把本扩展点的贡献投影进 context，
 * 由每条工具行复用。挂载点因此不会按工具行数各发一次请求，也不各自持有开合状态。
 *
 * 边界与既有的会话级 provider 一致：草稿态、没有宿主服务上下文或目录未宣告时都提供 `null`，
 * 工具行因此不渲染入口、不发请求。
 */
const NativePluginToolDetailEntriesContext = createContext<
  readonly NativePluginSessionMountRef[] | null
>(null);

/** 工具附页可复用的贡献；没有边界或边界不可用时为 `null`。 */
export function useNativePluginToolDetailEntries(): readonly NativePluginSessionMountRef[] | null {
  return useContext(NativePluginToolDetailEntriesContext);
}

interface NativePluginToolDetailProviderProps {
  children: ReactNode;
  workspacePath: string;
  workspaceIdentity?: string | undefined;
  remoteSessionId?: string | undefined;
  /** 会话级扩展点：草稿态（null）不列举，也不提供任何入口。 */
  sessionId: string | null;
}

export function NativePluginToolDetailProvider({
  children,
  remoteSessionId,
  sessionId,
  workspaceIdentity,
  workspacePath,
}: NativePluginToolDetailProviderProps) {
  const services = useOptionalServices();
  if (!services || !sessionId || !isNativePluginSessionMountSupported("session.tool.detail")) {
    return (
      <NativePluginToolDetailEntriesContext.Provider value={null}>
        {children}
      </NativePluginToolDetailEntriesContext.Provider>
    );
  }
  return (
    <ConnectedNativePluginToolDetail
      remoteSessionId={remoteSessionId}
      sessionId={sessionId}
      workspaceIdentity={workspaceIdentity}
      workspacePath={workspacePath}
    >
      {children}
    </ConnectedNativePluginToolDetail>
  );
}

function ConnectedNativePluginToolDetail({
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
    slot: "session.tool.detail",
    workspaceIdentity,
    workspacePath,
  });
  // 依赖列举结果而不是每次渲染新建数组：工具行是 memo 的，入口引用要稳定。
  const entries = useMemo(
    () =>
      projectNativePluginSessionMountRefs({
        panels: list.panels,
        slot: "session.tool.detail",
      }),
    [list.panels],
  );
  return (
    <NativePluginToolDetailEntriesContext.Provider value={entries}>
      {children}
    </NativePluginToolDetailEntriesContext.Provider>
  );
}
