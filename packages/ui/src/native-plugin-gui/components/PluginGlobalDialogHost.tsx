import { PluginPaneHost } from "./PluginPaneHost.js";
import type { PluginGuiOpenSurfaceRequest } from "../contract.js";

/**
 * 全局弹窗与窄屏抽屉宿主（`app.dialog` 以及 `<768px` 视口激活的插件面板）。
 */
export function PluginGlobalDialogHost({
  onClose,
  request,
}: {
  request: PluginGuiOpenSurfaceRequest | null;
  onClose: () => void;
}) {
  if (!request) return null;
  return (
    <PluginPaneHost
      frozenContext={request.frozenContext}
      onClose={onClose}
      pluginId={request.pluginId}
      presentation="sheet"
      sessionId={request.sessionId}
      surfaceId={request.surfaceId}
      title={request.title}
      titleI18n={request.titleI18n}
    />
  );
}
