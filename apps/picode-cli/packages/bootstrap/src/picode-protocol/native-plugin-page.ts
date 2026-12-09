import {
  zcodeNativePluginPageParamsSchema,
  zcodeNativePluginPageQueryApiParamsSchema,
  zcodeNativePluginPageSettingsParamsSchema,
  type ZCodeNativePluginPageResult,
  type ZCodeNativePluginPageSettingsResult,
} from "@picode/shared";
import {
  NativePluginPageInstances,
  type NativePluginPageInstancesOptions,
  type NativePluginPageSelectionInstance,
  type NativePluginPageSelectionInstanceInput,
} from "./native-plugin-page-instances.js";
import type { NativePluginRuntimeAuthority } from "./native-plugin-runtime-authority.js";

const MAX_CONCURRENT_READS = 4;
const unavailable = {
  status: "error",
  code: "plugin_page_instance_unavailable",
  message: "Plugin page is not available",
} as const;
const invalidSettings = {
  status: "error",
  code: "plugin_page_instance_invalid",
  message: "Plugin page settings request is invalid",
} as const;

export function createProtocolNativePluginPage(
  getRuntime: () => NativePluginRuntimeAuthority | undefined,
  ports: Omit<NativePluginPageInstancesOptions, "runtime" | "limits" | "maxBytes"> = {},
) {
  let instances: NativePluginPageInstances | undefined;
  let activeReads = 0;
  let disconnected = false;
  let closing: Promise<void> | undefined;
  return {
    dispose() {
      disconnected = true;
      closing ??= instances?.dispose() ?? Promise.resolve();
      instances = undefined;
      return closing;
    },
    queryApi(raw: unknown) {
      const parsed = zcodeNativePluginPageQueryApiParamsSchema.safeParse(raw);
      if (!parsed.success) return { status: "error", code: "plugin_page_instance_invalid", message: "Invalid page API query" } as const;
      if (disconnected || !instances) return { status: "apiAvailability", availability: { status: "stale_binding" } } as const;
      return instances.queryApi(parsed.data);
    },
    async request(raw: unknown) {
      const parsed = zcodeNativePluginPageParamsSchema.safeParse(raw);
      if (!parsed.success) {
        return {
          status: "error",
          code: "plugin_page_instance_invalid",
          message: "Plugin page instance request is invalid",
        } as const;
      }
      const runtime = getRuntime();
      if (disconnected || !runtime) return unavailable;
      instances ??= new NativePluginPageInstances({ runtime, ...ports });
      const { kind, ...input } = parsed.data;
      switch (kind) {
        case "list": {
          const result = await instances.list(input);
          return disconnected ? unavailable : result;
        }
        case "listSettingsPages":
          return instances.listSettingsPages(parsed.data);
        case "openSettingsPage":
          return instances.openSettingsPage(parsed.data);
        case "pageResource":return instances.resource(parsed.data,parsed.data.intent.op==="confirm");
        case "interactionPage":return instances.interactionPage(parsed.data);
        case "decisionReview":return instances.decisionReview(parsed.data);
        case "configureSettingsPage":
          return instances.configureSettingsPage(parsed.data);
        case "open":
          return instances.open(input);
        case "close":
          return instances.close(input);
        case "recheckCopyText":
          return instances.recheckCopyText(input);
        case "registerUntrustedHtmlPreview":
          return instances.registerUntrustedHtmlPreview(input);
        case "read": {
          if (activeReads >= MAX_CONCURRENT_READS) return unavailable;
          activeReads += 1;
          try {
            const result = await instances.read(input);
            if (disconnected) return unavailable;
            if (result.status === "error") return result;
            const { bytes, contentLength, contentType } = result.asset;
            return {
              status: "resource",
              base64: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64"),
              contentLength,
              contentType,
              ...(result.allowUntrustedHtmlPreview ? { allowUntrustedHtmlPreview: true } : {}),
            } satisfies ZCodeNativePluginPageResult;
          } finally {
            activeReads -= 1;
          }
        }
        case "readPreview": {
          if (activeReads >= MAX_CONCURRENT_READS) return unavailable;
          activeReads += 1;
          try {
            const result = await instances.readPreview(input);
            if (disconnected) return unavailable;
            if (result.status === "error" || result.status === "previewGone") return result;
            const { bytes, contentLength, contentType } = result.asset;
            return {
              status: "resource",
              base64: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64"),
              contentLength,
              contentType,
            } satisfies ZCodeNativePluginPageResult;
          } finally {
            activeReads -= 1;
          }
        }
      }
    },
    settings(raw: unknown): ZCodeNativePluginPageSettingsResult | typeof invalidSettings {
      const parsed = zcodeNativePluginPageSettingsParamsSchema.safeParse(raw);
      if (!parsed.success) return invalidSettings;
      const runtime = getRuntime();
      if (disconnected || !runtime) return { status: "unavailable" };
      instances ??= new NativePluginPageInstances({ runtime, ...ports });
      return instances.settings(parsed.data);
    },
    readSelectionInstance(
      input: NativePluginPageSelectionInstanceInput,
    ): NativePluginPageSelectionInstance | undefined {
      if (disconnected) return undefined;
      return instances?.readSelectionInstance(input);
    },
  };
}
