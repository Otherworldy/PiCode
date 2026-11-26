import { configureZCodePlugin } from "../plugins.js";
import { failure, isAttachedInstance, pageHandle } from "./native-plugin-page-helpers.js";
import type {
  NativePluginPageInstanceFailure,
  NativePluginPageListing,
  NativePluginPageOpenInput,
  NativePluginPageOpenOutcome,
  PageInstance,
  PageOwner,
} from "./native-plugin-page-types.js";
import type { NativePluginRuntimeAuthority } from "./native-plugin-runtime-authority.js";
import type { ZCodeNativePluginPageParams } from "@picode/shared";

export type SettingsPageOperation<K> = Extract<ZCodeNativePluginPageParams, { kind: K }>;

export function listPluginSettingsPages(input: {
  runtime: NativePluginRuntimeAuthority;
  owner: PageOwner;
  installedPluginId: string;
  maxListedPages: number;
  collectCandidates: () => Array<{ pluginId: string; contributionId: string; title: string; viewId: string }>;
  checkBinding: (candidate: { pluginId: string; contributionId: string; title: string; viewId: string }) => void;
}) {
  const pages: Array<NativePluginPageListing & { viewId: string }> = [];
  for (const candidate of input.collectCandidates()) {
    if (pages.length >= input.maxListedPages) break;
    try {
      input.checkBinding(candidate);
    } catch {
      continue;
    }
    pages.push({
      pluginId: candidate.pluginId,
      contributionId: candidate.contributionId,
      title: candidate.title,
      viewId: candidate.viewId,
    });
  }
  return { status: "listedSettingsPages" as const, pages };
}

export async function runOpenSettingsPage(input: {
  open: (req: NativePluginPageOpenInput, viewId: string) => Promise<
    { status: "ok"; instance: PageInstance } | NativePluginPageInstanceFailure
  >;
  req: SettingsPageOperation<"openSettingsPage">;
}): Promise<
  | { status: "openedSettingsPage"; instance: Extract<NativePluginPageOpenOutcome, { status: "opened" }>["instance"] & { viewId: string } }
  | NativePluginPageInstanceFailure
> {
  const outcome = await input.open({ ...input.req, pluginId: input.req.installedPluginId }, input.req.viewId);
  if (outcome.status === "error") return outcome;
  if (!outcome.instance.settingsPage) return failure("plugin_page_instance_unsupported");
  return {
    status: "openedSettingsPage" as const,
    instance: { ...pageHandle(outcome.instance, []).instance, viewId: outcome.instance.binding.viewId },
  };
}

export async function runConfigureSettingsPage(input: {
  runtime: NativePluginRuntimeAuthority;
  instances: Map<string, PageInstance>;
  readOwner: (raw: SettingsPageOperation<"configureSettingsPage">) => { status: "ok"; owner: PageOwner } | NativePluginPageInstanceFailure;
  isLive: (instance: PageInstance) => boolean;
  req: SettingsPageOperation<"configureSettingsPage">;
}) {
  const resolved = input.readOwner(input.req);
  if (resolved.status === "error") return resolved;
  const instance = input.instances.get(input.req.instanceId);
  if (!isAttachedInstance(instance, resolved.owner, input.instances) || !instance.settingsPage || instance.settingsPage.saving) {
    return failure("plugin_page_instance_unavailable");
  }
  const validateSettingsPage = () => {
    const current = input.readOwner(input.req);
    if (current.status !== "ok" || !isAttachedInstance(instance, current.owner, input.instances) || !input.isLive(instance)) {
      throw new Error("Plugin settings page is no longer available");
    }
  };
  instance.settingsPage.saving = true;
  try {
    validateSettingsPage();
    await configureZCodePlugin({
      options: input.req.options,
      clearOptionKeys: input.req.clearOptionKeys,
      credentialOptionKeys: input.req.credentialOptionKeys,
      scope: input.req.scope,
      pluginId: instance.pluginId,
      pluginStorageRoot: input.runtime.storageRoot,
      env: input.runtime.env,
      workingDirectory: instance.workspace.workspacePath,
      workspaceIdentity: instance.workspace.workspaceIdentity,
      validateSettingsPage,
    });
    return { status: "saved" as const };
  } catch {
    return failure("plugin_page_instance_unavailable");
  } finally {
    instance.settingsPage.saving = false;
  }
}
