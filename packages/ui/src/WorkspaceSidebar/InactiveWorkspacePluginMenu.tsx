import type { IServiceAccessor } from "@picode/services";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu.js";
import { ServiceProvider } from "@/hooks/useServices.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import {
  PluginActionItems,
  PluginGuiDirectoryProvider,
  useOptionalPluginGuiDirectory,
  type PluginGuiHostWorkspace,
} from "@/native-plugin-gui/index.js";

export function InactiveWorkspacePluginMenu({
  workspace,
  services,
}: {
  workspace: PluginGuiHostWorkspace;
  services: IServiceAccessor;
}) {
  const currentDirectory = useOptionalPluginGuiDirectory();
  if (!currentDirectory || !services.nativePluginGuiService) return null;

  // 非当前项目只在打开菜单时读取自己的目录，由壳层处理显式选择后的项目切换。
  return (
    <ServiceProvider services={services}>
      <PluginGuiDirectoryProvider
        observeOpenSurfaceEvents={false}
        onOpenSurface={(request) => currentDirectory.openSurface(request, workspace)}
        workspace={workspace}
      >
        <WorkspacePluginMenuItems />
      </PluginGuiDirectoryProvider>
    </ServiceProvider>
  );
}

function WorkspacePluginMenuItems() {
  const { intl } = useZCodeIntl();
  const directory = useOptionalPluginGuiDirectory();
  return (
    <>
      <PluginActionItems mode="dropdownItems" slot="workspace.menu" />
      {directory?.loading ? (
        <DropdownMenuItem disabled>
          {intl.formatMessage({ id: "pluginUi.gui.loadingWorkspaceMenu" })}
        </DropdownMenuItem>
      ) : directory?.loadFailed ? (
        <DropdownMenuItem
          onSelect={(event) => {
            event.preventDefault();
            void directory.refreshContributions();
          }}
        >
          {intl.formatMessage({ id: "pluginUi.gui.retryWorkspaceMenu" })}
        </DropdownMenuItem>
      ) : null}
    </>
  );
}
