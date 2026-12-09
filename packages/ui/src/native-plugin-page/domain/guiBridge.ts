import type { ZCodeNativePluginGuiEvent } from "@picode/shared";
import { NATIVE_PLUGIN_PAGE_PREVIEW_MAX_BYTES } from "@picode/shared";
import type { IDisposable } from "@picode/rpc";
import {
  NATIVE_PLUGIN_PAGE_PROTOCOL,
  NATIVE_PLUGIN_PAGE_PROTOCOL_VERSION,
  type NativePluginPageBinding,
  type NativePluginPageChannel,
  type NativePluginPageGuiBridgeConfig,
  type NativePluginPageHostSettingsPort,
} from "../contract.js";
import { createGuiBridgeJobsHelper } from "./guiBridgeJobs.js";
import {dispatchInteractionFrame} from "./guiBridgeInteraction.js";
import {dispatchPageResources} from "./guiBridgeResources.js";
import { dispatchPageApiQuery } from "./guiBridgeQuery.js";

export interface NativePluginPageHostAppearance {
  theme: "light" | "dark";
  locale: string;
}

type GuiPort = NativePluginPageHostSettingsPort & Partial<Pick<EventTarget, "addEventListener" | "removeEventListener">>;

export interface NativePluginPageGuiBridge {
  adoptPort(port: GuiPort): void;
  pushAppearance(appearance: NativePluginPageHostAppearance): void;
  dispose(): void;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * 隔离页面 `MessagePort` → 统一 `nativePlugin/gui` Bridge 通道适配器。
 * 强制校验信封、频道令牌与实例 ID，并由宿主注入绑定身份（插件、工作区、会话、冻结上下文），
 * 页面不可篡改任何宿主身份字段。
 */
export function createNativePluginPageGuiBridge(input: {
  channel: NativePluginPageChannel;
  binding: NativePluginPageBinding;
  config: NativePluginPageGuiBridgeConfig;
}): NativePluginPageGuiBridge {
  const { binding, channel, config } = input;
  let port: GuiPort | null = null;
  let eventSub: IDisposable | null = null;
  let disposed = false;
  let subscribedSurfaceId: string | null = null;
  let includePageFeatures = false;
  let latestAppearance: NativePluginPageHostAppearance | null = null;

  const post = (frame: Record<string, unknown>) => {
    if (disposed || !port) return;
    try {
      port.postMessage({
        protocol: NATIVE_PLUGIN_PAGE_PROTOCOL,
        version: NATIVE_PLUGIN_PAGE_PROTOCOL_VERSION,
        channel: channel.token,
        instanceId: binding.instanceId,
        ...frame,
      });
    } catch {
      dispose();
    }
  };
  const postAppearance = ({ theme, locale }: NativePluginPageHostAppearance) =>
    post({ type: "hostAppearance", theme, locale });

  const jobs = createGuiBridgeJobsHelper({
    binding,
    config,
    isDisposed: () => disposed,
    post,
  });

  const subscribeSurface = async (surfaceId: string, sinceStateRevision?: number, sinceStreamWatermark?: string) => {
    subscribedSurfaceId = surfaceId;
    try {
      const res = await config.service.request({
        kind: "subscribeSurface",
        workspace: config.workspace,
        pluginId: binding.pluginId,
        surfaceId,
        ...(config.sessionId ? { sessionId: config.sessionId } : {}),
        ...(sinceStateRevision !== undefined ? { sinceStateRevision } : {}),
        ...(sinceStreamWatermark ? { sinceStreamWatermark } : {}),
      });
      if (disposed || res.status !== "surfaceState") return;
      post({
        type: "guiState",
        surfaceId: res.surfaceId,
        stateRevision: res.stateRevision,
        state: res.state,
        streams: res.streams,
        ...(includePageFeatures ? { pageFeatures: { jobs: true, ...(config.resources?{resources:true}:{}), ...(config.queryApi ? { apiQuery: true } : {}) } } : {}),
      });
    } catch {
      // 忽略瞬时订阅失败
    }
  };

  const handleMessage = (event: { data: unknown }) => {
    if (disposed || channel.state !== "ready" || !channel.guiBridge) return;
    const data = event.data;
    if (!isRecord(data)) return;
    if (
      data.protocol !== NATIVE_PLUGIN_PAGE_PROTOCOL ||
      data.version !== NATIVE_PLUGIN_PAGE_PROTOCOL_VERSION ||
      data.channel !== channel.token ||
      data.instanceId !== binding.instanceId
    ) {
      return;
    }
    if(dispatchInteractionFrame(data,config,post))return;
    if (data.type === "guiSubscribe") {
      // 宿主绑定唯一决定 surfaceId，拒绝页面通过消息篡改或订阅同插件其它表面。
      if (
        typeof data.surfaceId === "string" &&
        data.surfaceId.trim() &&
        data.surfaceId.trim() !== config.surfaceId
      ) {
        return;
      }
      const sinceStateRevision = typeof data.sinceStateRevision === "number" ? data.sinceStateRevision : undefined;
      const sinceStreamWatermark = typeof data.sinceStreamWatermark === "string" ? data.sinceStreamWatermark : undefined;
      if (data.includePageFeatures === true) includePageFeatures = true;
      void subscribeSurface(config.surfaceId, sinceStateRevision, sinceStreamWatermark);
      return;
    }
    if (data.type === "guiCall") {
      const requestId = typeof data.requestId === "string" ? data.requestId.trim() : "";
      const method = typeof data.method === "string" ? data.method.trim() : "";
      if (!requestId || !method) return;
      const params = isRecord(data.params) ? data.params : undefined;
      void config.service
        .request({
          kind: "call",
          workspace: config.workspace,
          pluginId: binding.pluginId,
          method,
          ...(config.sessionId ? { sessionId: config.sessionId } : {}),
          commandId: requestId,
          ...(params ? { params: params as Record<string, never> } : {}),
          ...(config.frozenContext ? { frozenContext: config.frozenContext } : {}),
        })
        .then(
          (result) => {
            post({ type: "guiCallResult", requestId, result });
          },
          () => {
            post({
              type: "guiCallResult",
              requestId,
              result: {
                status: "called",
                commandId: requestId,
                outcome: "error",
                code: "call_failed",
                message: "Plugin call failed",
              },
            });
          },
        );
      return;
    }
    if (data.type === "guiOpenSurface") {
      const surfaceId = typeof data.surfaceId === "string" ? data.surfaceId.trim() : "";
      if (!surfaceId) return;
      const params = isRecord(data.params) ? data.params : undefined;
      config.onOpenSurface?.(surfaceId, params);
      void config.service
        .request({
          kind: "openSurface",
          workspace: config.workspace,
          pluginId: binding.pluginId,
          surfaceId,
          ...(config.sessionId ? { sessionId: config.sessionId } : {}),
          ...(params ? { params: params as Record<string, never> } : {}),
          ...(config.frozenContext ? { frozenContext: config.frozenContext } : {}),
        })
        .catch(() => undefined);
      return;
    }
    if (data.type === "guiRegisterHtmlPreview") {
      const requestId = typeof data.requestId === "string" ? data.requestId.trim() : "";
      const html = typeof data.html === "string" ? data.html : "";
      if (!requestId) return;
      const previewHost = config.untrustedHtmlPreview;
      if (!previewHost || html.length === 0 || html.length > NATIVE_PLUGIN_PAGE_PREVIEW_MAX_BYTES) {
        post({
          type: "guiRegisterHtmlPreviewResult",
          requestId,
          ok: false,
          code: previewHost ? "invalid_html" : "preview_unavailable",
        });
        return;
      }
      void previewHost
        .register(html)
        .then(
          (result) => {
            if (result.ok) {
              post({
                type: "guiRegisterHtmlPreviewResult",
                requestId,
                ok: true,
                previewUrl: result.previewUrl,
                ...(result.bridgeScriptUrl ? { bridgeScriptUrl: result.bridgeScriptUrl } : {}),
              });
            } else {
              post({
                type: "guiRegisterHtmlPreviewResult",
                requestId,
                ok: false,
                ...(result.code ? { code: result.code } : {}),
              });
            }
          },
          () => {
            post({
              type: "guiRegisterHtmlPreviewResult",
              requestId,
              ok: false,
              code: "preview_failed",
            });
          },
        );
      return;
    }
    if (!dispatchPageResources(data,config.resources,post) && !dispatchPageApiQuery(data, config.queryApi, post)) jobs.handleMessage(data);
  };

  function dispose() {
    if (disposed) return;
    disposed = true;
    jobs.clear();
    const p = port;
    port = null;
    if (p) {
      try {
        p.onmessage = null;
        p.removeEventListener?.("close", dispose);
        p.removeEventListener?.("messageerror", dispose);
        p.close();
      } catch {
        // ignore close errors
      }
    }
    eventSub?.dispose();
    eventSub = null;
    if (subscribedSurfaceId) {
      void config.service
        .request({
          kind: "unsubscribeSurface",
          workspace: config.workspace,
          pluginId: binding.pluginId,
          surfaceId: subscribedSurfaceId,
          ...(config.sessionId ? { sessionId: config.sessionId } : {}),
        })
        .catch(() => undefined);
      subscribedSurfaceId = null;
    }
  }

  return {
    adoptPort(next) {
      if (disposed || port !== null || channel.state !== "ready" || !channel.guiBridge) {
        try {
          next.close();
        } catch {
          // ignore
        }
        return;
      }
      port = next;
      next.onmessage = handleMessage;
      // 页面主动释放端口时仍可能保持挂载；在这里同步释放宿主订阅，不等 iframe 卸载。
      next.addEventListener?.("close", dispose);
      next.addEventListener?.("messageerror", dispose);
      next.start?.();
      if (latestAppearance) postAppearance(latestAppearance);
      if (config.untrustedHtmlPreview) {
        post({
          type: "guiPreviewConfig",
          available: true,
          ...(config.untrustedHtmlPreview.bridgeScriptUrl
            ? { bridgeScriptUrl: config.untrustedHtmlPreview.bridgeScriptUrl }
            : {}),
        });
      }
      if (!config.interaction && config.service.onGuiEvent) {
        const matchesSession = (eventSessionId: string | undefined) =>
          config.sessionId ? eventSessionId === config.sessionId : !eventSessionId;
        let lastSequence = 0;
        let latestWorkspaceRevision = 0;
        let pollingGap = false;

        const dispatchEvent = (ev: ZCodeNativePluginGuiEvent) => {
          if (disposed) return;
          if (ev.type === "state" && ev.pluginId === binding.pluginId) {
            if (!matchesSession(ev.sessionId)) return;
            if (ev.surfaceId !== config.surfaceId) return;
            post({
              type: "guiState",
              surfaceId: ev.surfaceId,
              stateRevision: ev.stateRevision,
              state: ev.state,
            });
          } else if (ev.type === "stream" && ev.pluginId === binding.pluginId) {
            if (!matchesSession(ev.sessionId)) return;
            post({
              type: "guiStream",
              streamId: ev.streamId,
              watermark: ev.watermark,
              reset: ev.reset,
              chunk: ev.chunk,
            });
          } else if (
            ev.type === "workspaceInvalidated" &&
            ev.pluginId === binding.pluginId &&
            ev.workspaceKey === binding.scopeKey &&
            ev.revision > latestWorkspaceRevision
          ) {
            latestWorkspaceRevision = ev.revision;
            post({
              type: "guiWorkspaceInvalidated",
              revision: ev.revision,
            });
          } else if (
            ev.type === "jobUpdated" &&
            ev.pluginId === binding.pluginId &&
            ev.workspaceKey === binding.scopeKey &&
            matchesSession(ev.sessionId)
          ) {
            jobs.trackJob(ev.job);
            post({
              type: "guiJobUpdated",
              job: ev.job,
            });
          }
        };

        eventSub = config.service.onGuiEvent(binding.scopeKey)((packet) => {
          if (disposed) return;
          if (packet.sequence > lastSequence + 1 && lastSequence > 0 && !pollingGap) {
            const gapSince = lastSequence;
            pollingGap = true;
            lastSequence = packet.sequence;
            void config.service
              .request({
                kind: "pollEvents",
                workspace: config.workspace,
                ...(config.sessionId ? { sessionId: config.sessionId } : {}),
                sinceSequence: gapSince,
              })
              .then((batch) => {
                if (disposed || batch.status !== "events") return;
                lastSequence = Math.max(lastSequence, batch.sequence);
                if (batch.reset) {
                  if (subscribedSurfaceId) void subscribeSurface(subscribedSurfaceId);
                  const nextRevision = Math.max(latestWorkspaceRevision + 1, batch.sequence);
                  latestWorkspaceRevision = nextRevision;
                  post({ type: "guiWorkspaceInvalidated", revision: nextRevision });
                  void jobs.recoverTrackedJobs();
                  return;
                }
                for (const replayed of batch.events) {
                  dispatchEvent(replayed);
                }
                dispatchEvent(packet.event);
              })
              .catch(() => undefined)
              .finally(() => {
                pollingGap = false;
              });
            return;
          }
          lastSequence = Math.max(lastSequence, packet.sequence);
          dispatchEvent(packet.event);
        });
      }
    },
    pushAppearance(appearance) {
      if (disposed) return;
      if (
        latestAppearance &&
        latestAppearance.theme === appearance.theme &&
        latestAppearance.locale === appearance.locale
      ) {
        return;
      }
      latestAppearance = { ...appearance };
      postAppearance(appearance);
    },
    dispose,
  };
}
