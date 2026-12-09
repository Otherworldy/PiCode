import type { IServiceAccessor } from "@picode/services";
import type { IPlatformService } from "@picode/shared";
import type {
  NativePluginPageBinding,
  NativePluginPageCopyTextExecutor,
  NativePluginPageFrameSource,
  NativePluginPageHostSettingsService,
  NativePluginPageSelectFileExecutor,
  NativePluginPageUntrustedHtmlPreviewHost,
} from "../contract.js";
import { readNativePluginPageHostSettingsService } from "../domain/hostSettings.js";
import {
  buildNativePluginPageWorkspace,
  nativePluginPageScopeKey,
} from "../domain/launchTarget.js";
import {
  buildNativePluginPreviewUrl,
  createNativePluginPageFrameSource,
  readNativePluginPageAppLocation,
  resolveNativePluginPageAppAncestor,
} from "../domain/pageUrl.js";
import {
  buildNativePluginPageCopyTextAuthorizer,
  buildNativePluginPageCopyTextExecutor,
} from "./nativePluginPageCopyTextExecutor.js";
import { createPageApiInspector } from "./nativePluginPageApiInspector.js";
import { createNativePluginPageRelease } from "./nativePluginPageRelease.js";
import { buildNativePluginPageSelectFileExecutor } from "./nativePluginPageSelectFileExecutor.js";
import { buildNativePluginPageWorkspaceFileOpenExecutor } from "./nativePluginPageWorkspaceFileOpenExecutor.js";
import type { NativePluginPageWorkspaceFileOpen } from "./useNativePluginPageWorkspaceFileOpen.js";

export interface OpenedEmbeddedPluginPage {
  title: string;
  queryApi: ReturnType<typeof createPageApiInspector>;
  binding: NativePluginPageBinding;
  source: NativePluginPageFrameSource;
  allowedPreviewOrigin?: string;
  untrustedHtmlPreview?: NativePluginPageUntrustedHtmlPreviewHost;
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
  sessionId?: string;
  interactionId?:string;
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
    kind: "open",...(input.interactionId?{interactionId:input.interactionId}:{}),
    pluginId: input.pluginId,
    ...(input.sessionId ? { sessionId: input.sessionId } : {}),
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
  const hasPreviewIntent =
    instance.scopedPlatformIntents?.includes("untrusted-html-preview") === true;
  const resolvedPreviewOrigin = hasPreviewIntent
    ? await input.platform?.resolveNativePluginPreviewOrigin?.().catch(() => undefined)
    : undefined;
  if (!input.isCurrent()) {
    release?.();
    return { status: "stale" };
  }
  const source = createNativePluginPageFrameSource({
    appAncestor,
    instance,
    origin,
    ...(resolvedPreviewOrigin ? { previewOrigin: resolvedPreviewOrigin } : {}),
  });
  if (!source || !release) {
    release?.();
    return { status: "failed" };
  }
  const allowedPreviewOrigin =
    hasPreviewIntent && resolvedPreviewOrigin && source.csp.includes(`frame-src ${resolvedPreviewOrigin}`)
      ? resolvedPreviewOrigin
      : undefined;
  const bridgeScriptUrl =
    allowedPreviewOrigin && instance.previewBridgeToken
      ? (buildNativePluginPreviewUrl({
          previewOrigin: allowedPreviewOrigin,
          pageOrigin: origin,
          generation: instance.generation,
          instanceId: instance.instanceId,
          token: instance.previewBridgeToken,
          asset: "bridge",
        }) ?? undefined)
      : undefined;
  const untrustedHtmlPreview: NativePluginPageUntrustedHtmlPreviewHost | undefined =
    allowedPreviewOrigin
      ? {
          ...(bridgeScriptUrl ? { bridgeScriptUrl } : {}),
          async register(html) {
            const reg = await service.control({
              kind: "registerUntrustedHtmlPreview",
              workspace,
              instanceId: instance.instanceId,
              html,
            });
            if (reg.status !== "previewRegistered") {
              return { ok: false, code: "preview_register_failed" };
            }
            const previewUrl = buildNativePluginPreviewUrl({
              previewOrigin: allowedPreviewOrigin,
              pageOrigin: origin,
              generation: reg.generation,
              instanceId: instance.instanceId,
              token: reg.previewToken,
              asset: "doc",
            });
            if (!previewUrl) return { ok: false, code: "preview_url_invalid" };
            return {
              ok: true,
              previewUrl,
              ...(reg.bridgeAssetAvailable && bridgeScriptUrl ? { bridgeScriptUrl } : {}),
            };
          },
        }
      : undefined;
  const selectionService = input.services.nativePluginPlatformSelectionService;
  const page = {
      interaction:!!input.interactionId,
      ...(allowedPreviewOrigin ? { allowedPreviewOrigin } : {}),
      ...(untrustedHtmlPreview ? { untrustedHtmlPreview } : {}),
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
  };
  return { status: "opened", page: { ...page, queryApi: createPageApiInspector(service, workspace, page, input.isCurrent) } };
}
