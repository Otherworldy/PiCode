import { randomBytes } from "node:crypto";
import { NATIVE_PLUGIN_PAGE_PREVIEW_MAX_BYTES } from "@picode/shared";
import type { NativePluginPageAssetResolver } from "./native-plugin-page-assets.js";
import { failure, sameToken } from "./native-plugin-page-helpers.js";
import { canUseUntrustedHtmlPreviewIntent } from "./native-plugin-page-intents.js";
import {
  NATIVE_PLUGIN_PAGE_PREVIEW_LIMITS,
  type NativePluginPageReadPreviewInput,
  type NativePluginPageReadPreviewOutcome,
  type NativePluginPageRegisterPreviewOutcome,
  type PageInstance,
} from "./native-plugin-page-types.js";
import type { NativePluginRuntimeAuthority } from "./native-plugin-runtime-authority.js";

/**
 * 隔离页面受控不可信 HTML 预览的内存登记与读取：
 * 字节与生命周期完全归 CLI Host 的 `PageInstance` 所有，与实例关闭、代次切换和撤权同钟清空。
 */

export function clearInstanceHtmlPreviews(instance: PageInstance): void {
  instance.previews?.clear();
}

export function registerInstanceHtmlPreview(input: {
  runtime: NativePluginRuntimeAuthority;
  capabilitySupported: (id: string) => boolean;
  instance: PageInstance;
  html: string;
}): NativePluginPageRegisterPreviewOutcome {
  const { runtime, capabilitySupported, instance, html } = input;
  if (
    instance.settingsPage ||
    !canUseUntrustedHtmlPreviewIntent(runtime, capabilitySupported, instance)
  ) {
    clearInstanceHtmlPreviews(instance);
    return failure("plugin_page_instance_not_granted");
  }
  const bytes = Buffer.from(html, "utf8");
  if (bytes.byteLength === 0 || bytes.byteLength > NATIVE_PLUGIN_PAGE_PREVIEW_MAX_BYTES) {
    return failure("plugin_page_instance_invalid");
  }
  const previews = (instance.previews ??= new Map());
  while (previews.size >= NATIVE_PLUGIN_PAGE_PREVIEW_LIMITS.maxPreviewsPerInstance) {
    const oldest = previews.keys().next().value;
    if (oldest === undefined) break;
    previews.delete(oldest);
  }
  const previewToken = randomBytes(32).toString("base64url");
  previews.set(previewToken, { bytes, createdAt: Date.now() });
  return {
    status: "previewRegistered",
    previewToken,
    generation: instance.binding.generation,
    bridgeAssetAvailable: Boolean(instance.previewBridge && instance.previewBridgeToken),
  };
}

export async function readInstanceHtmlPreview(input: {
  runtime: NativePluginRuntimeAuthority;
  capabilitySupported: (id: string) => boolean;
  resolver: NativePluginPageAssetResolver;
  instances: Map<string, PageInstance>;
  isLive: (instance: PageInstance) => boolean;
  request: NativePluginPageReadPreviewInput;
}): Promise<NativePluginPageReadPreviewOutcome> {
  const { runtime, capabilitySupported, resolver, instances, isLive, request } = input;
  const instance = instances.get(request.instanceId);
  if (!instance || instance.closed || !isLive(instance)) {
    if (instance) clearInstanceHtmlPreviews(instance);
    return request.asset === "doc"
      ? { status: "previewGone" }
      : failure("plugin_page_instance_denied");
  }
  if (
    instance.settingsPage ||
    !canUseUntrustedHtmlPreviewIntent(runtime, capabilitySupported, instance)
  ) {
    clearInstanceHtmlPreviews(instance);
    return failure("plugin_page_instance_denied");
  }

  if (request.asset === "doc") {
    const previews = instance.previews;
    if (!previews || previews.size === 0) return { status: "previewGone" };
    for (const [token, entry] of previews.entries()) {
      if (!sameToken(token, request.token)) continue;
      // 命中后刷新 Map 插入位次，使淘汰顺序遵循真实 LRU 而非 FIFO。
      previews.delete(token);
      previews.set(token, entry);
      return {
        status: "ok",
        asset: {
          bytes: entry.bytes,
          contentLength: entry.bytes.byteLength,
          contentType: "text/html; charset=utf-8",
        },
      };
    }
    return { status: "previewGone" };
  }

  if (
    !instance.previewBridge ||
    !instance.previewBridgeToken ||
    !sameToken(instance.previewBridgeToken, request.token)
  ) {
    return failure("plugin_page_instance_denied");
  }
  try {
    const asset = await resolver.read({
      binding: instance.binding,
      contributionId: instance.contributionId,
      relativePath: instance.previewBridge,
      ...(request.signal === undefined ? {} : { signal: request.signal }),
    });
    if (
      instance.closed ||
      instances.get(instance.instanceId) !== instance ||
      !isLive(instance) ||
      !canUseUntrustedHtmlPreviewIntent(runtime, capabilitySupported, instance)
    ) {
      return failure("plugin_page_instance_denied");
    }
    return {
      status: "ok",
      asset: {
        bytes: asset.bytes,
        contentLength: asset.contentLength,
        contentType: "text/javascript; charset=utf-8",
      },
    };
  } catch (error) {
    if ((error as { name?: unknown } | undefined)?.name === "AbortError") throw error;
    return failure("plugin_page_instance_denied");
  }
}
