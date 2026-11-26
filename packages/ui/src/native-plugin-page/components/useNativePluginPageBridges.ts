import { useEffect, useMemo } from "react";
import type {
  NativePluginPageBinding,
  NativePluginPageChannel,
  NativePluginPageGuiBridgeConfig,
  NativePluginPageHostSettingsService,
} from "../contract.js";
import { createNativePluginPageGuiBridge } from "../domain/guiBridge.js";
import { createNativePluginPageHostSettingsBridge } from "../domain/hostSettings.js";

export function useNativePluginPageBridges(input: {
  channel: NativePluginPageChannel | null;
  binding: NativePluginPageBinding;
  settingsService?: NativePluginPageHostSettingsService | null;
  guiBridge?: NativePluginPageGuiBridgeConfig | null;
}) {
  const { channel, binding, settingsService, guiBridge } = input;
  const hostSettingsBridge = useMemo(
    () =>
      channel && settingsService
        ? createNativePluginPageHostSettingsBridge({
            channel,
            instanceId: binding.instanceId,
            schedule: (dispose) => {
              const timer = setTimeout(dispose, 0);
              return () => clearTimeout(timer);
            },
            service: settingsService,
          })
        : null,
    [binding.instanceId, channel, settingsService],
  );
  const pageGuiBridge = useMemo(
    () =>
      channel && guiBridge
        ? createNativePluginPageGuiBridge({ channel, binding, config: guiBridge })
        : null,
    [binding, channel, guiBridge],
  );

  useEffect(() => {
    if (!pageGuiBridge) return;
    return () => pageGuiBridge.dispose();
  }, [pageGuiBridge]);

  useEffect(() => {
    if (!hostSettingsBridge) return;
    hostSettingsBridge.retain();
    return () => hostSettingsBridge.release();
  }, [hostSettingsBridge]);

  return { hostSettingsBridge, pageGuiBridge };
}
