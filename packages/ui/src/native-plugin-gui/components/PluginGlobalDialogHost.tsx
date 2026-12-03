import { useLayoutEffect, useRef } from "react";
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
  const currentRequest = useRef<PluginGuiOpenSurfaceRequest | null>(null);
  useLayoutEffect(() => {
    currentRequest.current = request;
    return () => {
      currentRequest.current = null;
    };
  }, [request]);
  if (!request) return null;
  const confirmation = request.confirmation;
  return (
    <PluginPaneHost
      confirmation={confirmation && {
        actionId: confirmation.actionId,
        onResult: (result) => currentRequest.current === request && confirmation.onResult(result),
      }}
      frozenContext={request.frozenContext}
      onClose={() => {
        if (currentRequest.current !== request) return;
        currentRequest.current = null;
        onClose();
      }}
      pluginId={request.pluginId}
      presentation={request.slot === "workspace.sidePane.tab" || request.slot === "workspace.bottomPane.tab" ? "sheet" : "dialog"}
      sessionId={request.sessionId}
      surfaceId={request.surfaceId}
      title={request.title}
      titleI18n={request.titleI18n}
    />
  );
}
