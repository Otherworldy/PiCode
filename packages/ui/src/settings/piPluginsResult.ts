import type { ZCodePiPluginsResult } from "@picode/shared";
import { usePiPluginUpdateStore } from "@/store/piPluginUpdateStore.js";

type PiPlugins = ZCodePiPluginsResult["plugins"];
type PiPluginConfigs = NonNullable<ZCodePiPluginsResult["configs"]>;

/**
 * 变更类操作（安装 / 更新 / 卸载 / 启停）的回执统一写回：列表、配置与更新快照。
 * `clearedId` 把该条目从「可更新」快照里剔除，避免刚更新完还挂着旧徽标；
 * 传入卸载 id 时同样能清掉已不存在条目的残留记录。
 *
 * 现有更新 store 只按当前工作区 key 保存一份快照：回执来自别的目标时不复用它的旧值，
 * 否则会把上一个工作区的更新角标写到新 key 上。
 */
export function applyPiPluginsResult(
  workspaceKey: string,
  result: ZCodePiPluginsResult,
  apply: {
    plugins: (value: PiPlugins) => void;
    configs: (value: PiPluginConfigs) => void;
  },
  clearedId?: string,
) {
  apply.plugins(result.plugins);
  apply.configs(result.configs ?? []);
  const state = usePiPluginUpdateStore.getState();
  const sameTarget = state.workspaceKey === workspaceKey;
  const previousUpdates = sameTarget ? state.updates : [];
  const updates = [...(result.updates ?? previousUpdates)];
  state.apply(
    workspaceKey,
    clearedId ? updates.filter((item) => item.id !== clearedId) : updates,
    result.updatesCheckedAt ?? (sameTarget ? state.checkedAt : undefined),
  );
}
