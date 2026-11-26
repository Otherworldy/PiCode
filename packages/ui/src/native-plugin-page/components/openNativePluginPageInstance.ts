import type { IServiceAccessor } from "@picode/services";
import type { IPlatformService } from "@picode/shared";
import type {
  NativePluginPageBinding,
  NativePluginPageCopyTextExecutor,
  NativePluginPageFrameSource,
  NativePluginPageHostSettingsService,
  NativePluginPageSelectFileExecutor,
} from "../contract.js";
import { readNativePluginPageHostSettingsService } from "../domain/hostSettings.js";
import {
  buildNativePluginPageWorkspace,
  nativePluginPageScopeKey,
} from "../domain/launchTarget.js";
import {
  createNativePluginPageFrameSource,
  readNativePluginPageAppLocation,
  resolveNativePluginPageAppAncestor,
} from "../domain/pageUrl.js";
import {
  buildNativePluginPageCopyTextAuthorizer,
  buildNativePluginPageCopyTextExecutor,
} from "./nativePluginPageCopyTextExecutor.js";
import { createNativePluginPageRelease } from "./nativePluginPageRelease.js";
import { buildNativePluginPageSelectFileExecutor } from "./nativePluginPageSelectFileExecutor.js";
import { buildNativePluginPageWorkspaceFileOpenExecutor } from "./nativePluginPageWorkspaceFileOpenExecutor.js";
import type { NativePluginPageWorkspaceFileOpen } from "./useNativePluginPageWorkspaceFileOpen.js";

export interface OpenedEmbeddedPluginPage {
  title: string;
  binding: NativePluginPageBinding;
  source: NativePluginPageFrameSource;
  channelToken: string;
  appAncestor: string;
  release: () => void;
  settingsService: NativePluginPageHostSettingsService | null;
  selectFile: NativePluginPageSelectFileExecutor | undefined;
  copyText: NativePluginPageCopyTextExecutor | undefined;
  openWorkspaceFile: NativePluginPageWorkspaceFileOpen | undefined;
}

export async function openNativePluginPageInstance(input: {
  services: IServiceAccessor;
  platform: IPlatformService | undefined;
  pluginId: string;
  contributionId: string;
  title: string;
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
  isCurrent: () => boolean;
}): Promise<
  | { status: "opened"; page: OpenedEmbeddedPluginPage }
  | { status: "unavailable" | "failed" | "stale" }
> {
  const service = input.services.nativePluginPageService;
  const resolveOrigin = input.platform?.resolveNativePluginPageOrigin;
  const workspace = buildNativePluginPageWorkspace({
    remoteSessionId: input.remoteSessionId,
    workspaceIdentity: input.workspaceIdentity,
    workspacePath: input.workspacePath,
  });
  if (!service || !resolveOrigin || !workspace) return { status: "unavailable" };
  const appAncestor = resolveNativePluginPageAppAncestor(readNativePluginPageAppLocation());
  if (!appAncestor) return { status: "unavailable" };

  const origin = await resolveOrigin();
  if (!input.isCurrent()) return { status: "stale" };
  if (!origin) return { status: "unavailable" };

  const result = await service.control({
    contributionId: input.contributionId,
    kind: "open",
    pluginId: input.pluginId,
    workspace,
  });
  const instance = result.status === "opened" ? result.instance : null;
  const stale = !input.isCurrent();
  const matches =
    instance?.pluginId === input.pluginId && instance?.contributionId === input.contributionId;
  const release = instance
    ? createNativePluginPageRelease({
        instanceId: instance.instanceId,
        service,
        workspace,
      })
    : null;
  if (!instance || !matches) {
    release?.();
    return { status: stale ? "stale" : "failed" };
  }
  if (stale) {
    release?.();
    return { status: "stale" };
  }
  const source = createNativePluginPageFrameSource({ appAncestor, instance, origin });
  if (!source || !release) {
    release?.();
    return { status: "failed" };
  }
  const selectionService = input.services.nativePluginPlatformSelectionService;
  return {
    status: "opened",
    page: {
      appAncestor,
      binding: {
        contributionId: instance.contributionId,
        installGeneration: instance.generation,
        instanceId: instance.instanceId,
        pluginId: instance.pluginId,
        scopeKey: nativePluginPageScopeKey(workspace),
      },
      channelToken: instance.token,
      copyText: buildNativePluginPageCopyTextExecutor({
        authorize: buildNativePluginPageCopyTextAuthorizer({
          instanceId: instance.instanceId,
          service,
          workspace,
        }),
        instance,
      }),
      openWorkspaceFile: buildNativePluginPageWorkspaceFileOpenExecutor({
        instance,
        platform: input.platform ?? null,
        selectionService,
        workspace,
      }),
      release,
      selectFile: buildNativePluginPageSelectFileExecutor({
        instance,
        platform: input.platform ?? null,
        selectionService,
        workspace,
      }),
      settingsService: readNativePluginPageHostSettingsService(service),
      source,
      title: input.title,
    },
  };
}
