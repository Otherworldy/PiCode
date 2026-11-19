import type { PluginStoreActions } from "@/settings/PluginStoreCard.js";
import { PluginStoreCard } from "@/settings/PluginStoreCard.js";
import { useJustAddedIds } from "@/settings/pluginRowMotion.js";
import type { StorePluginItem } from "@/settings/pluginStoreListing.js";

/** 已安装列表：给刚出现（刚装好）的条目加入场高亮；卡片自身不保存「上一轮」状态。 */
export function PluginStoreCardList({
  items,
  actions,
  locale,
}: {
  items: readonly StorePluginItem[];
  actions: PluginStoreActions;
  locale: string;
}) {
  const justAdded = useJustAddedIds(items.map((item) => item.id));
  return (
    <>
      {items.map((item) => (
        <PluginStoreCard
          key={item.id}
          item={item}
          actions={actions}
          locale={locale}
          justAdded={justAdded.has(item.id)}
        />
      ))}
    </>
  );
}
