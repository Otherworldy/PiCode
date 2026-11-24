import type { IServiceAccessor } from "@picode/services";
import type { IPlatformService } from "@picode/shared";
import { executeNativePluginWorkspaceFileOpen } from "@/plugin-host-services/nativePluginWorkspaceFileOpen.js";
import { nativePluginPageScopeKey, type NativePluginPageWorkspace } from "../domain/launchTarget.js";
import type { NativePluginPageOpenedHandle } from "./nativePluginPageSelectFileExecutor.js";
import type { NativePluginPageWorkspaceFileOpen } from "./useNativePluginPageWorkspaceFileOpen.js";

export function buildNativePluginPageWorkspaceFileOpenExecutor({
  instance,
  platform,
  selectionService,
  workspace,
}: {
  instance: NativePluginPageOpenedHandle;
  platform: IPlatformService | null;
  selectionService: IServiceAccessor["nativePluginPlatformSelectionService"];
  workspace: NativePluginPageWorkspace;
}): NativePluginPageWorkspaceFileOpen | undefined {
  const intents: readonly string[] = instance.scopedPlatformIntents ?? [];
  if (!intents.includes("open-workspace-file")) return undefined;
  if (platform?.canSelectFilePath !== true || workspace.remoteSessionId) {
    return { status: "unavailable", reason: "workspace-host-requires-desktop-client" };
  }
  const resolve = selectionService?.open?.bind(selectionService);
  if (!resolve || typeof platform.openExternalFile !== "function") {
    return { status: "unavailable", reason: "open-workspace-file-unavailable" };
  }
  return {
    status: "available",
    run: ({ referenceId, isCurrent }) => executeNativePluginWorkspaceFileOpen({
      clientKind: "desktop",
      isCurrent,
      platform,
      request: {
        instance: { instanceId: instance.instanceId, pluginId: instance.pluginId, surface: "page" },
        referenceId,
        workspace: { ...workspace, workspaceKey: nativePluginPageScopeKey(workspace) },
      },
      resolve,
      trusted: true,
    }),
  };
}
