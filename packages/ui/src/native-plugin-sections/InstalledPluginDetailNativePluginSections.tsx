import type { IServiceAccessor } from "@picode/services";
import type { ZCodeNativePluginPageTarget } from "@picode/shared";
import { NativePluginSections } from "@/NativePluginSections.js";

type Service = NonNullable<IServiceAccessor["nativePluginPageService"]>;

/**
 * 已安装插件详情的原生区块挂载。
 *
 * 目标只有一个：当前详情行的已安装插件 ID。列举与打开都带 `installedPluginId`，
 * 因此不会把另一个已安装插件的 `plugins.detail` 区块渲染到这份详情里；按目标重建列表，
 * 切换详情行时旧实例随卸载关闭。服务与工作区由详情所有者注入，避免再解析一份目标。
 */
export function InstalledPluginDetailNativePluginSections({
  pluginId,
  revision,
  service,
  workspace,
}: {
  pluginId: string | null | undefined;
  /** 详情内授权结果变化时重建列表：重新列举当前目标自己的区块。 */
  revision?: number | undefined;
  service: Service | null | undefined;
  workspace: ZCodeNativePluginPageTarget["workspace"] | null | undefined;
}) {
  const target = pluginId?.trim();
  if (!service || !workspace || !target) return null;
  return (
    <NativePluginSections
      key={`plugins.detail:${target}:${revision ?? 0}`}
      installedPluginId={target}
      service={service}
      slot="plugins.detail"
      workspace={workspace}
    />
  );
}
