import { useEffect } from "react";
import type { ZCodePluginMarketplaceSummary } from "@picode/shared";
import { claimMarketplaceAutoRefresh } from "./officialMarketplaceAutoRefresh.js";
import { isPublicStoreMarketplaceId } from "./pluginStoreListing.js";

/**
 * 设置页打开时对公开来源做节流后的自动刷新。
 *
 * 只处理传入的来源列表：关闭来源已被调用方过滤，因此不会占用节流占位，也不会被
 * 自动刷新重新拉取。手动刷新与开关切换都走各自的写命令，不经过这里。
 * 目录读取失败（来源存在性未知）时调用方传 `enabled: false`，不对未知来源发请求。
 */
export function usePluginStoreAutoRefresh(input: {
  enabled: boolean;
  loading: boolean;
  marketplaces: readonly ZCodePluginMarketplaceSummary[];
  onRefresh: (marketplace: string) => void;
  scopeKey: string;
}): void {
  const { enabled, loading, marketplaces, onRefresh, scopeKey } = input;
  useEffect(() => {
    if (!enabled || loading) return;
    for (const source of marketplaces) {
      if (
        isPublicStoreMarketplaceId(source.id) &&
        claimMarketplaceAutoRefresh(source.id, source.lastUpdated, scopeKey)
      ) {
        onRefresh(source.id);
      }
    }
  }, [enabled, loading, marketplaces, onRefresh, scopeKey]);
}
