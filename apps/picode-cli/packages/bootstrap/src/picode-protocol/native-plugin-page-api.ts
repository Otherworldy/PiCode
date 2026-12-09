import { getPluginUiCapability, getPluginUiEvent } from "@picode/contracts";
import type { ZCodeNativePluginApiAvailability, ZCodeNativePluginApiQuery } from "@picode/shared";
import { STATUS_EVENT,STATUS_READ } from "./native-plugin-session-status.js";
import type { PageInstance } from "./native-plugin-page-types.js";
import type { PageRunnerInspector } from "./native-plugin-runner-dispatch.js";
import type { NativePluginRuntimeAuthority } from "./native-plugin-runtime-authority.js";

/** Inspect an already verified instance. No temporary binding, grant request, reader, runner or event subscription. */
export function inspectPageApi(
  runtime: NativePluginRuntimeAuthority,
  instance: PageInstance,
  query: ZCodeNativePluginApiQuery,
  capabilitySupported: (id: string) => boolean,
  inspectRunnerAction?: PageRunnerInspector,
): ZCodeNativePluginApiAvailability {
  const contribution = runtime.readBoundUiContribution(instance.binding);
  if (!contribution || contribution.id !== instance.contributionId)
    return { status: "stale_binding" };
  const event = query.kind === "event";
  const declaration = event ? getPluginUiEvent(query.id) : getPluginUiCapability(query.id);
  const declared = event ? contribution.subscriptions : contribution.capabilities;
  if (!declaration || !declared.includes(query.id)) return { status: "unknown" };
  const usesV2=!event && ["plugin.settings.read","plugin.settings.write","workspace.git.read","app.models.complete"].includes(query.id) && query.versions.includes(2);
  const version=usesV2?2:declaration.contractVersion;
  if (!query.versions.includes(version)) return { status: "unsupported_version" };
  if (!declaration.supported || (!event && !capabilitySupported(query.id)))
    return { status: "unsupported_host" };

  if (declaration.scope === "session") {
    if (!instance.session) return { status: "missing_target", version };
    const lease = runtime.authority.readLease({
      kind: "session",
      sessionId: instance.session.id,
      workspaceKey: instance.workspaceKey,
    });
    if (lease?.leaseId !== instance.session.leaseId) return { status: "stale_binding" };
    if (!lease) return { status: "missing_target", version };
  }

  // 此查询描述实际加载的页面路径。目录中存在的 runner 或事件 ID 不是当前面板已有相应端口的证明。
  const gesture =
    !event &&
    ((!!instance.interactionId && (query.id==="session.toolInteraction.images"||query.id==="session.toolInteraction.respond"))||query.id==="navigation.open"||query.id==="workspace.automations.runNow"||query.id === "platform.select-file" ||
      query.id === "platform.copy-text" ||
      query.id === "platform.open-workspace-file");
  if (query.id === "platform.open-workspace-file" && instance.attachment.kind !== "desktop") {
    return { status: "unsupported_route", version };
  }
  const settingsEvent =
    event && query.id === "app.settings.changed" && instance.settings && !instance.settings.closed;
  const direct =
    gesture ||
    settingsEvent ||
    (!event && (query.id === "app.client.read" || query.id === "platform.untrusted-html-preview"));
  const viaAction =
    !direct &&
    !event &&
    inspectRunnerAction &&
    contribution.runner &&
    contribution.actions.some((action) => action.requires.includes(query.id));
  const eventRead = query.id==="workspace.files.changed"?"workspace.files.read":query.id === "session.history.changed" ? "session.read" : query.id === STATUS_EVENT ? STATUS_READ : undefined;
  const viaHistory = event && eventRead && contribution.capabilities.includes(eventRead) && inspectRunnerAction && contribution.runner;
  if (!direct && !viaAction && !viaHistory) {
    return { status: "unsupported_route", version };
  }
  const capabilityId = viaHistory ? eventRead! : settingsEvent ? "app.settings.read" : query.id;
  const descriptor = runtime.read({
    pluginId: instance.pluginId,
    target: { family: "capability", id: capabilityId, version:declaration.contractVersion },
    workspaceKey: declaration.scope === "app" ? "" : instance.workspaceKey,
    attachmentWorkspaceKey: instance.workspaceKey,
  });
  if (
    !descriptor ||
    descriptor.viewId !== instance.binding.viewId ||
    descriptor.denial === "stale_install" ||
    descriptor.installIdentity !== instance.binding.installIdentity ||
    descriptor.installDigest !== instance.binding.installDigest ||
    descriptor.assemblyId !== instance.binding.assemblyId
  )
    return { status: "stale_binding" };
  if (!descriptor.granted) return { status: "not_granted", version };
  return {
    status:
      viaAction || viaHistory
        ? inspectRunnerAction(instance, query.id, query.kind,version)
        : gesture
          ? "gesture_required"
          : "available",
    version,
  };
}
