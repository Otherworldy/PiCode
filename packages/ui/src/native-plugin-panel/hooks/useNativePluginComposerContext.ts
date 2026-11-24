import { collectPluginUiComposerContextActions } from "@picode/plugin-sdk";
import { useCallback, type RefObject } from "react";
import type {
  NativePluginPanelSnapshot,
  NativePluginPanelState,
  NativePluginPanelTargetInput,
} from "../contract.js";
import type { NativePluginPanelSnapshotPort } from "../domain/panelObservation.js";
import { buildNativePluginPanelTarget } from "../domain/panelRequest.js";
import { readNativePluginPanelOpenedSnapshot } from "../domain/panelSnapshot.js";

export function useNativePluginComposerContext(
  input: NativePluginPanelTargetInput & { contributionId: string; pluginId: string },
  port: NativePluginPanelSnapshotPort,
  activeSnapshot: RefObject<NativePluginPanelSnapshot | null>,
): NativePluginPanelState["addComposerContext"] {
  const {
    contributionId,
    pluginId,
    remoteSessionId,
    sessionId,
    slot,
    workspaceIdentity,
    workspacePath,
  } = input;
  return useCallback(
    async (snapshot, { actionId, text }, add) => {
      if (
        slot !== "session.composer.toolbar" ||
        !sessionId ||
        activeSnapshot.current !== snapshot
      ) {
        return false;
      }
      // 管理进程撤权后，会话进程的观察可能还在停等。按同一目标只读复核当前授权和声明。
      const result = await port.zcodeAgentService
        .requestNativePluginSessionPanel(
          buildNativePluginPanelTarget(
            { remoteSessionId, workspaceIdentity, workspacePath },
            sessionId,
            { contributionId, displayOnly: true, kind: "open", pluginId },
            slot,
          ),
        )
        .catch(() => undefined);
      if (result?.status !== "opened" || result.panel.slot !== slot) return false;
      const read = readNativePluginPanelOpenedSnapshot({ contributionId, pluginId, result });
      if (read.status !== "ready") return false;
      const { conflictingActionId, localActions } = collectPluginUiComposerContextActions(
        read.value.snapshot.view,
      );
      // 等待读取时会话、端口或观察均可能失效，交付前再复核捕获的快照。
      return (
        conflictingActionId === undefined &&
        localActions.get(actionId) === text &&
        activeSnapshot.current === snapshot &&
        add()
      );
    },
    [
      activeSnapshot,
      contributionId,
      pluginId,
      port,
      remoteSessionId,
      sessionId,
      slot,
      workspaceIdentity,
      workspacePath,
    ],
  );
}
