import type { IServiceAccessor } from "@picode/services";
import type { ZCodeNativePluginApiQuery, ZCodeNativePluginApiAvailability } from "@picode/shared";
import type { NativePluginPageWorkspace } from "../domain/launchTarget.js";
import type { NativePluginPageBinding, NativePluginPageCopyTextExecutor, NativePluginPageSelectFileExecutor, NativePluginPageUntrustedHtmlPreviewHost } from "../contract.js";
import type { NativePluginPageWorkspaceFileOpen } from "./useNativePluginPageWorkspaceFileOpen.js";

interface MountedPagePorts {
  binding: Pick<NativePluginPageBinding, "instanceId">;
  copyText?: NativePluginPageCopyTextExecutor;
  selectFile?: NativePluginPageSelectFileExecutor;
  openWorkspaceFile?: NativePluginPageWorkspaceFileOpen;
  untrustedHtmlPreview?: NativePluginPageUntrustedHtmlPreviewHost;
}

/** Only the platform endpoints that were really mounted may survive a positive Host answer. */
export function createPageApiInspector(
  service: NonNullable<IServiceAccessor["nativePluginPageService"]>,
  workspace: NativePluginPageWorkspace,
  page: MountedPagePorts,
  isCurrent: () => boolean,
) {
  return async (query: ZCodeNativePluginApiQuery): Promise<ZCodeNativePluginApiAvailability> => {
    if (!isCurrent()) return { status: "stale_binding" };
    const result = await service.control({ kind: "queryApi", workspace, instanceId: page.binding.instanceId, query }).catch(() => undefined);
    if (!isCurrent()) return { status: "stale_binding" };
    if (result?.status !== "apiAvailability") return { status: "unknown" };
    const answer = result.availability;
    if (query.kind === "capability" && (answer.status === "available" || answer.status === "gesture_required")) {
      const missing =
        (query.id === "platform.copy-text" && !page.copyText) ||
        (query.id === "platform.select-file" && !page.selectFile) ||
        (query.id === "platform.open-workspace-file" && page.openWorkspaceFile?.status !== "available") ||
        (query.id === "platform.untrusted-html-preview" && !page.untrustedHtmlPreview);
      if (missing) return { status: "unsupported_route", version: answer.version };
    }
    return answer;
  };
}
