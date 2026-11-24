import {
  pluginHostPreferencesRequestSchema,
  pluginHostPreferencesResponseSchema,
  pluginHostPreferencesWriteResultSchema,
  zcodeProtocolMethods,
  type PluginHostPreferencesSnapshot,
  type PluginHostPreferencesPatch,
} from "@picode/shared";
import type { ZCodeProtocolAgentServerContext } from "./server-types.js";

/**
 * 私有 stdio 读路径的显式超时：Host 未接入或迟迟不回时按「不可用」结算。
 * 不重试是规格的一部分——重试会把「读一次」变成隐含的重放。
 */
export const NATIVE_PLUGIN_HOST_PREFERENCES_TIMEOUT_MS = 5_000;

/**
 * 已提交共享偏好快照的唯一读取入口（4.2）。
 *
 * 调用方只拿得到公开快照或一次失败：未接入的 Host、远程 Agent、请求失败、取消与超时都不交付值，
 * 也不退化成默认值。失败原因由调用方统一折叠成「不可用」，不向插件透传。
 */
export type NativePluginHostPreferencesReader = (
  signal: AbortSignal,
) => Promise<PluginHostPreferencesSnapshot>;
export type NativePluginHostPreferencesWriter = (patch: PluginHostPreferencesPatch) => Promise<boolean>;

export function createNativePluginHostPreferencesWriter(
  client: Pick<ZCodeProtocolAgentServerContext, "requestClient">,
): NativePluginHostPreferencesWriter {
  return async (patch) => {
    const response = await client.requestClient(
      zcodeProtocolMethods.nativePluginWriteHostPreferences,
      patch,
      pluginHostPreferencesWriteResultSchema,
      { timeoutMs: NATIVE_PLUGIN_HOST_PREFERENCES_TIMEOUT_MS },
    );
    return response.status === "saved";
  };
}

/**
 * 把 CLI→Host 的私有请求封装成可复用适配器。参数是严格空对象：不带身份、附件、
 * 工作区或初始化标记，Host 只回答公开快照或「不可用」。
 */
export function createNativePluginHostPreferencesReader(
  client: Pick<ZCodeProtocolAgentServerContext, "requestClient">,
): NativePluginHostPreferencesReader {
  return async (signal) => {
    const result = await client.requestClient(
      zcodeProtocolMethods.nativePluginRequestHostPreferences,
      pluginHostPreferencesRequestSchema.parse({}),
      pluginHostPreferencesResponseSchema,
      { signal, timeoutMs: NATIVE_PLUGIN_HOST_PREFERENCES_TIMEOUT_MS },
    );
    // 交付边界自己再校验一次：传输层与 Host 实现都不决定插件能看到什么。
    const response = pluginHostPreferencesResponseSchema.parse(result);
    if (response.status !== "available") {
      // 未初始化与未接入对插件是同一件事：不给原因、不给默认值。
      throw new Error("Host shared preferences are unavailable");
    }
    return response.snapshot;
  };
}
