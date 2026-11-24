import { useEffect } from "react";
import {
  buildHostSharedPreferencesInitializationPatch,
  buildHostSharedPreferencesSettingsPatch,
} from "@picode/shared";
import {
  isDesktopHostSharedPreferencesClient,
  readLegacyHostSharedPreferences,
} from "@/lib/hostSharedPreferences.js";
import { createHostSharedPreferencesController } from "@/lib/hostSharedPreferencesController.js";
import { logger } from "@/logger.js";
import { useZCodeStore } from "@/store/StoreProvider.js";
import { useOptionalPlatform } from "./usePlatform.js";
import { useOptionalServices } from "./useServices.js";

/**
 * Host 共享偏好同步：主题与任务通知偏好。
 *
 * - 读取 Host 快照；Host 未初始化时由桌面客户端写入旧本地值种子。
 * - 订阅 Host 所有者广播的权威事件，按 revision 应用到运行态。
 * - 应用路径不写回 Host；用户意图由 store 的唯一提交路径负责。
 *
 * 语言偏好由 `IntlProvider` 用同一频道与同一白名单构造器处理，
 * 因为实际语言解析发生在 i18n 层。
 */
function useHostSharedPreferencesSync(): void {
  const services = useOptionalServices();
  const platform = useOptionalPlatform();
  const applyHostSharedPreferences = useZCodeStore((state) => state.applyHostSharedPreferences);

  useEffect(() => {
    const settingService = services?.settingService;
    if (!settingService) return;
    const broadcastService = services?.broadcastService;
    const getSystemLocale = platform?.getSystemLocale;
    const resolveSystemLocale = getSystemLocale ? () => getSystemLocale() : undefined;

    const controller = createHostSharedPreferencesController({
      apply: applyHostSharedPreferences,
      canSeed: () => isDesktopHostSharedPreferencesClient(platform),
      port: {
        commit: async (patch, options) => {
          await settingService.update(buildHostSharedPreferencesSettingsPatch(patch, options));
        },
        initialize: async (seed, options) => {
          await settingService.update(buildHostSharedPreferencesInitializationPatch(seed, options));
        },
      },
      readLegacyLocalPreferences: readLegacyHostSharedPreferences,
      readSettings: () => settingService.get(),
      resolveSystemLocale,
      warn: (message, details) => logger.warn(`[host-shared-preferences] ${message}`, details),
    });

    // 先订阅再读快照：重连时断线期间的事件不会让客户端停在更旧的本地值。
    const subscription = broadcastService?.onMessage((message) => {
      controller.handleBroadcastMessage(message);
    });
    void controller.start();

    return () => {
      subscription?.dispose();
      controller.dispose();
    };
  }, [applyHostSharedPreferences, platform, services]);
}

/** 根层挂载点：只做同步副作用，不渲染内容。 */
export function HostSharedPreferencesSync(): null {
  useHostSharedPreferencesSync();
  return null;
}
