import { useEffect, useState } from "react";
import { useWorkspaceServicesResolution } from "@/hooks/useWorkspaceServices.js";
import type { NativePluginPanelTargetInput } from "../contract.js";
import { isNativePluginSessionPanelScopeSupported } from "../domain/sessionPanelEntry.js";

/**
 * 面板读取的连接身份。`runtimeRevision` 跟随既有 Agent runtime 重启事件推进：
 * 重连（含配对手机重新附着）后必须重新列举/重读快照，不沿用旧连接结果，也不做增量回放。
 */
export function useNativePluginPanelConnection(input: NativePluginPanelTargetInput) {
  const resolution = useWorkspaceServicesResolution(
    input.workspacePath,
    input.remoteSessionId,
    input.workspaceIdentity,
    null,
  );
  const [runtimeRevision, setRuntimeRevision] = useState(0);
  const workspaceKey = input.workspaceIdentity?.trim() || input.workspacePath;
  const services = resolution.services;
  const rpcReady = resolution.rpcReady && isNativePluginSessionPanelScopeSupported(input);

  useEffect(() => {
    if (!rpcReady) return;
    const subscription = services.zcodeAgentService.onAgentRuntimeRestarted((event) => {
      if (event.workspaceKey !== workspaceKey) return;
      setRuntimeRevision((current) => current + 1);
    });
    return () => subscription.dispose();
  }, [rpcReady, services, workspaceKey]);

  return { rpcReady, runtimeRevision, services, workspaceKey };
}
