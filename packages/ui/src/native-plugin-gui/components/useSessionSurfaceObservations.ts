import type { INativePluginGuiService } from "@picode/services";
import { uuidv7 } from "@picode/shared";
import { useCallback, useEffect, useRef } from "react";
import { useOptionalServices } from "@/hooks/useServices.js";
import type { PluginGuiContribution, PluginGuiHostWorkspace } from "../contract.js";

type Mounted = { service: INativePluginGuiService; release(): void };
type Identity = { pluginId: string; contributionId: string; viewId: string };

function retain(
  service: INativePluginGuiService,
  workspace: PluginGuiHostWorkspace,
  sessionId: string,
  entry: Identity,
): Mounted {
  const target = {
    kind: "observeSessionSurface" as const,
    workspace,
    sessionId,
    ...entry,
    mountId: uuidv7(),
  };
  let closed = false;
  const release = () => void service.request({ ...target, action: "release" }).catch(() => {});
  void service.request({ ...target, action: "retain" }).then(
    (reply) => {
      // 卸载和接纳可以交错；迟到的成功只归还原 mountId，不重试 retain。
      if (closed && reply.status === "sessionObservation" && reply.active) release();
    },
    () => {},
  );
  return {
    service,
    release() {
      if (!closed) {
        closed = true;
        release();
      }
    },
  };
}

/** 差分只描述这个组件的真实挂载；目录预取、状态快照和水位修复不经过这里。 */
export function reconcileMountedObservations(
  mounted: Map<string, Mounted>,
  service: INativePluginGuiService | undefined,
  workspace: PluginGuiHostWorkspace | null,
  sessionId: string | undefined,
  entries: readonly PluginGuiContribution[],
) {
  const desired = new Set<string>();
  if (service && workspace && sessionId && typeof globalThis.crypto?.getRandomValues === "function")
    for (const entry of entries) {
      if (!entry.viewId || !entry.hasBackend || entry.scope !== "session") continue;
      const { pluginId, contributionId, viewId } = entry;
      const key = JSON.stringify([
        workspace.workspaceIdentity?.trim() || workspace.workspacePath,
        workspace.remoteSessionId,
        sessionId,
        pluginId,
        contributionId,
        viewId,
      ]);
      desired.add(key);
      const old = mounted.get(key);
      if (old?.service === service) continue;
      old?.release();
      mounted.set(key, retain(service, workspace, sessionId, { pluginId, contributionId, viewId }));
    }
  for (const [key, item] of mounted)
    if (!desired.has(key)) {
      mounted.delete(key);
      item.release();
    }
}

export function useSessionSurfaceObservations(
  workspace: PluginGuiHostWorkspace | null,
  sessionId: string | undefined,
  entries: readonly PluginGuiContribution[],
) {
  const service = useOptionalServices()?.nativePluginGuiService;
  const mounted = useRef(new Map<string, Mounted>());
  useEffect(() => {
    reconcileMountedObservations(mounted.current, service, workspace, sessionId, entries);
  }, [service, workspace, sessionId, entries]);
  useEffect(() => {
    const owned = mounted.current;
    return () => reconcileMountedObservations(owned, undefined, null, undefined, []);
  }, []);
}

/** 只由已通过 origin/CSP 校验并实际挂载的 iframe 调用，不在父组件的 loading 占位上登记。 */
export function useFrameMountObservation(
  workspace: PluginGuiHostWorkspace | null,
  sessionId: string | undefined,
  entry: PluginGuiContribution,
) {
  const service = useOptionalServices()?.nativePluginGuiService;
  const { workspaceIdentity, workspacePath, remoteSessionId } = workspace ?? {};
  const { pluginId, contributionId, viewId } = entry;
  const eligible = entry.renderer === "page" && entry.scope === "session" && entry.hasBackend;
  return useCallback(() => {
    if (
      !eligible ||
      !service ||
      !workspacePath ||
      !sessionId ||
      !viewId ||
      typeof globalThis.crypto?.getRandomValues !== "function"
    )
      return;
    return retain(service, { workspacePath, workspaceIdentity, remoteSessionId }, sessionId, {
      pluginId,
      contributionId,
      viewId,
    }).release;
  }, [
    eligible,
    service,
    workspacePath,
    workspaceIdentity,
    remoteSessionId,
    sessionId,
    pluginId,
    contributionId,
    viewId,
  ]);
}
