import { useEffect, useMemo } from "react";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import type {
  NativePluginPageBinding,
  NativePluginPageChannel,
  NativePluginPageGuiBridgeConfig,
  NativePluginPageHostSettingsService,
} from "../contract.js";
import { createNativePluginPageGuiBridge } from "../domain/guiBridge.js";
import { createNativePluginPageHostSettingsBridge } from "../domain/hostSettings.js";

function readDocumentTheme(): "light" | "dark" {
  if (typeof document === "undefined") return "light";
  return document.documentElement.classList.contains("dark") ? "dark" : "light";
}

export function useNativePluginPageBridges(input: {
  channel: NativePluginPageChannel | null;
  binding: NativePluginPageBinding;
  settingsService?: NativePluginPageHostSettingsService | null;
  guiBridge?: NativePluginPageGuiBridgeConfig | null;
}) {
  const { locale } = useZCodeIntl();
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
    if (!pageGuiBridge) return;
    const sync = () => {
      pageGuiBridge.pushAppearance({ theme: readDocumentTheme(), locale });
    };
    sync();
    if (typeof document === "undefined" || typeof MutationObserver === "undefined") {
      return;
    }
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });
    return () => observer.disconnect();
  }, [locale, pageGuiBridge]);

  useEffect(() => {
    if (!hostSettingsBridge) return;
    hostSettingsBridge.retain();
    return () => hostSettingsBridge.release();
  }, [hostSettingsBridge]);

  return { hostSettingsBridge, pageGuiBridge };
}
