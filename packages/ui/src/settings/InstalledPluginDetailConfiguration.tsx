import { getPluginUiSlot } from "@picode/plugin-sdk";
import type { IPluginManagementService, IServiceAccessor } from "@picode/services";
import type { ZCodePluginInfo, ZCodePluginScope } from "@picode/shared";
import { type NativePluginPageWorkspace } from "@/native-plugin-page/index.js";
import {
  usePluginManagementStore,
  type PluginConfigPageTarget,
} from "@/store/pluginManagementStore.js";
import { InstalledPluginSettingsPage } from "./InstalledPluginSettingsPage.js";
import { PluginConfigSection } from "./PluginConfigSection.js";

export function InstalledPluginDetailConfiguration({
  plugin,
  pluginService,
  scope,
  contextGeneration,
  operationId,
  canEdit,
  workspace,
  pageService,
}: {
  plugin: ZCodePluginInfo;
  pluginService: IPluginManagementService;
  scope: ZCodePluginScope;
  contextGeneration: number;
  operationId: string | null;
  canEdit: boolean;
  workspace: NativePluginPageWorkspace;
  pageService: IServiceAccessor["nativePluginPageService"];
}) {
  const configurePlugin = usePluginManagementStore((state) => state.configurePlugin);
  const renderConfig = (page?: PluginConfigPageTarget) =>
    canEdit && Object.keys(plugin.userConfig ?? {}).length > 0 ? (
      <PluginConfigSection
        key={page?.target.instanceId ?? "detail"}
        plugin={plugin}
        operationId={operationId}
        scope={scope}
        requireTrustedSave={Boolean(page)}
        onSave={({ options, clearOptionKeys, credentialOptionKeys }) =>
          configurePlugin(
            plugin.id,
            options,
            pluginService,
            scope,
            clearOptionKeys,
            credentialOptionKeys,
            page,
          )
        }
      />
    ) : null;

  // 目录未发布时不挂载作者页组件，避免发起列举；原生配置不受槽位影响。
  if (
    getPluginUiSlot("settings.page")?.supported !== true ||
    !pageService ||
    !plugin.enabled ||
    !workspace.workspacePath
  ) {
    return renderConfig();
  }
  return (
    <InstalledPluginSettingsPage
      service={pageService}
      workspace={workspace}
      pluginId={plugin.id}
      contextGeneration={contextGeneration}
      busy={operationId !== null}
      renderConfig={renderConfig}
    />
  );
}
