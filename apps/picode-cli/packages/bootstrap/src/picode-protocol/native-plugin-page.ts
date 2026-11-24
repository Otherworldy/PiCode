import {
  zcodeNativePluginPageParamsSchema,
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
        case "list":
        case "listWithNavigation": {
          const result = await instances[kind](input);
          return disconnected ? unavailable : result;
        }
        case "listSettingsPages": {
          const result = await instances.listSettingsPages(parsed.data);
          return disconnected ? unavailable : result;
        }
        case "openSettingsPage":
          return instances.openSettingsPage(parsed.data);
        case "configureSettingsPage":
          return instances.configureSettingsPage(parsed.data);
        case "open":
          return instances.open(input);
        case "listSections":
          return instances.listSections(parsed.data);
        case "openSection":
          return instances.openSection(parsed.data);
        case "invokeSection":
          return instances.invokeSection(parsed.data);
        case "close":
          return instances.close(input);
        case "recheckCopyText":
          return instances.recheckCopyText(input);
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
              base64: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString(
                "base64",
              ),
              contentLength,
              contentType,
            } satisfies ZCodeNativePluginPageResult;
          } finally {
            activeReads -= 1;
          }
        }
      }
    },
    /**
     * 与 `request` 共用同一个页面实例注册表：设置租约挂在页面上，不能另起一份实例状态。
     * 同步返回：订阅、投递、ACK 与释放都要在这一次调用里完成复核与排队决策。
     */
    settings(raw: unknown): ZCodeNativePluginPageSettingsResult | typeof invalidSettings {
      const parsed = zcodeNativePluginPageSettingsParamsSchema.safeParse(raw);
      if (!parsed.success) return invalidSettings;
      const runtime = getRuntime();
      if (disconnected || !runtime) return { status: "unavailable" };
      instances ??= new NativePluginPageInstances({ runtime, ...ports });
      return instances.settings(parsed.data);
    },
    /**
     * 选择票据的实例读取口：与页面控制共用同一个注册表，不为票据另开一份实例状态。
     * 没打开过任何页面（注册表还没建立）时同样读不到。
     */
    readSelectionInstance(
      input: NativePluginPageSelectionInstanceInput,
    ): NativePluginPageSelectionInstance | undefined {
      if (disconnected) return undefined;
      return instances?.readSelectionInstance(input);
    },
  };
}
