import {
  isPluginUiContribution,
  PLUGIN_UI_CONTRACT_VERSION,
  PLUGIN_UI_PLATFORM_COPY_TEXT_CAPABILITY,
  PLUGIN_UI_PLATFORM_OPEN_WORKSPACE_FILE_CAPABILITY,
  PLUGIN_UI_PLATFORM_SELECT_FILE_CAPABILITY,
  PLUGIN_UI_PLATFORM_UNTRUSTED_HTML_PREVIEW_CAPABILITY,
} from "@picode/contracts";
import type { NativePluginBinding, NativePluginGrantTarget } from "@picode/pi-host";
import { createPluginHostPreferencesDelivery } from "@picode/shared";
import type {
  NativePluginPageSettingsOutcome,
  PageInstance,
  PageSettingsLease,
} from "./native-plugin-page-types.js";
import type { NativePluginRuntimeAuthority } from "./native-plugin-runtime-authority.js";

const APP_PAGE_SETTINGS_READ_CAPABILITY_ID = "app.settings.read";
const APP_PAGE_SETTINGS_CHANGED_EVENT_ID = "app.settings.changed";
const APP_SETTINGS_READ_TARGET: NativePluginGrantTarget = {
  family: "capability",
  id: APP_PAGE_SETTINGS_READ_CAPABILITY_ID,
  version: PLUGIN_UI_CONTRACT_VERSION,
};

export function declaresPageCapability(
  runtime: NativePluginRuntimeAuthority,
  instance: PageInstance,
  capabilityId: string,
): boolean {
  const gen = runtime.listAssembledContributions(instance.workspaceKey).find((e) => e.pluginId === instance.pluginId);
  if (!gen || gen.viewId !== instance.binding.viewId) return false;
  const found = gen.contributions.find((e) => e.id === instance.contributionId);
  return !!found && isPluginUiContribution(found) && found.capabilities.includes(capabilityId);
}

export function canUseWorkspaceFileIntent(
  runtime: NativePluginRuntimeAuthority,
  capabilitySupported: (id: string) => boolean,
  instance: PageInstance,
  capabilityId:
    | typeof PLUGIN_UI_PLATFORM_SELECT_FILE_CAPABILITY
    | typeof PLUGIN_UI_PLATFORM_OPEN_WORKSPACE_FILE_CAPABILITY
    | typeof PLUGIN_UI_PLATFORM_UNTRUSTED_HTML_PREVIEW_CAPABILITY,
): boolean {
  if (!capabilitySupported(capabilityId) || !declaresPageCapability(runtime, instance, capabilityId)) {
    return false;
  }
  let binding: NativePluginBinding | undefined;
  try {
    binding = runtime.issueBinding({
      attachmentId: instance.attachmentId,
      pluginId: instance.pluginId,
      scope: { kind: "workspace", workspaceKey: instance.workspaceKey },
      target: { family: "capability", id: capabilityId, version: PLUGIN_UI_CONTRACT_VERSION },
    });
    if (binding.viewId !== instance.binding.viewId) return false;
    runtime.authority.verifyBinding(binding);
    return true;
  } catch {
    return false;
  } finally {
    if (binding) runtime.authority.releaseBinding(binding.bindingId);
  }
}

export function canUseUntrustedHtmlPreviewIntent(
  runtime: NativePluginRuntimeAuthority,
  capabilitySupported: (id: string) => boolean,
  instance: PageInstance,
): boolean {
  return canUseWorkspaceFileIntent(
    runtime,
    capabilitySupported,
    instance,
    PLUGIN_UI_PLATFORM_UNTRUSTED_HTML_PREVIEW_CAPABILITY,
  );
}

export function copyTextIntents(
  runtime: NativePluginRuntimeAuthority,
  capabilitySupported: (id: string) => boolean,
  instance: PageInstance,
): Array<"copy-text"> {
  if (
    !capabilitySupported(PLUGIN_UI_PLATFORM_COPY_TEXT_CAPABILITY) ||
    !declaresPageCapability(runtime, instance, PLUGIN_UI_PLATFORM_COPY_TEXT_CAPABILITY)
  ) {
    return [];
  }
  let binding: NativePluginBinding | undefined;
  try {
    binding = runtime.issueBinding({
      attachmentId: instance.attachmentId,
      pluginId: instance.pluginId,
      scope: { kind: "app" },
      target: { family: "capability", id: PLUGIN_UI_PLATFORM_COPY_TEXT_CAPABILITY, version: PLUGIN_UI_CONTRACT_VERSION },
    });
    if (binding.viewId !== instance.binding.viewId) return [];
    runtime.authority.verifyBinding(binding);
    return ["copy-text"];
  } catch {
    return [];
  } finally {
    if (binding) runtime.authority.releaseBinding(binding.bindingId);
  }
}

export function verifyPageSettingsLease(
  runtime: NativePluginRuntimeAuthority,
  instance: PageInstance,
  lease: PageSettingsLease,
): boolean {
  try {
    runtime.authority.verifyBinding(instance.binding);
    runtime.authority.verifyBinding(lease.binding);
    return true;
  } catch {
    return false;
  }
}

export function closePageSettingsLease(runtime: NativePluginRuntimeAuthority, instance: PageInstance): void {
  const lease = instance.settings;
  if (!lease || lease.closed) return;
  lease.closed = true;
  lease.queue.close();
  lease.response = undefined;
  runtime.authority.releaseBinding(lease.binding.bindingId);
}

export function subscribePageSettingsLease(
  runtime: NativePluginRuntimeAuthority,
  instance: PageInstance,
  isLive: boolean,
): NativePluginPageSettingsOutcome {
  const existing = instance.settings;
  if (existing) {
    if (existing.closed) return { status: "unavailable" };
    if (verifyPageSettingsLease(runtime, instance, existing)) return { status: "subscribed" };
    closePageSettingsLease(runtime, instance);
    return { status: "unavailable" };
  }
  const declaresEvents =
    declaresPageCapability(runtime, instance, APP_PAGE_SETTINGS_READ_CAPABILITY_ID) &&
    runtime.listAssembledContributions(instance.workspaceKey).some(
      (g) =>
        g.pluginId === instance.pluginId &&
        g.viewId === instance.binding.viewId &&
        g.contributions.some(
          (c) =>
            c.id === instance.contributionId &&
            isPluginUiContribution(c) &&
            c.subscriptions.includes(APP_PAGE_SETTINGS_CHANGED_EVENT_ID),
        ),
    );
  if (!isLive || !declaresEvents) return { status: "unavailable" };
  let binding: NativePluginBinding;
  try {
    binding = runtime.issueBinding({
      attachmentId: instance.attachmentId,
      pluginId: instance.pluginId,
      scope: { kind: "app" },
      target: APP_SETTINGS_READ_TARGET,
    });
  } catch {
    return { status: "unavailable" };
  }
  if (
    binding.viewId !== instance.binding.viewId ||
    binding.installIdentity !== instance.binding.installIdentity ||
    binding.installDigest !== instance.binding.installDigest
  ) {
    runtime.authority.releaseBinding(binding.bindingId);
    return { status: "unavailable" };
  }
  const lease: PageSettingsLease = {
    binding,
    closed: false,
    queue: createPluginHostPreferencesDelivery({
      canDeliver: () => verifyPageSettingsLease(runtime, instance, lease),
      send: (sequence, payload) => {
        lease.response = { status: "delivery", sequence, payload };
        return true;
      },
    }),
  };
  instance.settings = lease;
  return { status: "subscribed" };
}

export function dispatchPageSettingsLease(
  runtime: NativePluginRuntimeAuthority,
  instance: PageInstance,
  dispatch: (queue: PageSettingsLease["queue"]) => void,
): NativePluginPageSettingsOutcome {
  const lease = instance.settings;
  if (!lease || lease.closed || !verifyPageSettingsLease(runtime, instance, lease)) {
    closePageSettingsLease(runtime, instance);
    return { status: "unavailable" };
  }
  dispatch(lease.queue);
  if (lease.queue.closed) {
    closePageSettingsLease(runtime, instance);
    return { status: "unavailable" };
  }
  const response = lease.response;
  lease.response = undefined;
  return response ?? { status: "idle" };
}
