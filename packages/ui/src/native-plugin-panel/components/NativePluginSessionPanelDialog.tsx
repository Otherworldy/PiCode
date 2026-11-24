import { useState, useSyncExternalStore } from "react";
import { ScopedErrorBoundary } from "@/ErrorBoundary.js";
import { Button } from "@/components/ui/button.js";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import {
  closeNativePluginSessionPanelDialog,
  getCurrentNativePluginSessionPanelDialog,
  subscribeNativePluginSessionPanelDialog,
} from "../app/sessionPanelDialogStore.js";
import type { NativePluginSessionPanelTarget } from "../contract.js";
import { buildNativePluginSessionPanelKey, resolveNativePluginSessionPanelRef } from "../domain/sessionPanelEntry.js";
import { useNativePluginPanelList } from "../hooks/useNativePluginPanel.js";
import { NativePluginPanelPane } from "./NativePluginPanelPane.js";

function SessionPanelBody({ target }: { target: NativePluginSessionPanelTarget }) {
  const { intl } = useZCodeIntl();
  const [selection, setSelection] = useState<string | null>(null);
  const { panels, loading, unavailable } = useNativePluginPanelList({ ...target, enabled: true });
  if (loading) {
    return (
      <p role="status" data-testid="native-plugin-session-panel-dialog-loading">
        {intl.formatMessage({ id: "nativePluginPanel.loading" })}
      </p>
    );
  }
  if (unavailable) {
    return (
      <p role="status" data-testid="native-plugin-session-panel-dialog-unavailable">
        {intl.formatMessage({ id: "nativePluginPanel.unavailable" })}
      </p>
    );
  }
  if (panels.length === 0) {
    return (
      <p role="status" data-testid="native-plugin-session-panel-dialog-empty">
        {intl.formatMessage({ id: "nativePluginSessionPanel.empty" })}
      </p>
    );
  }
  const panel = resolveNativePluginSessionPanelRef(panels, selection);
  const id = panel ? buildNativePluginSessionPanelKey(panel) : null;
  return (
    <>
      <div className="flex flex-wrap gap-2" data-testid="native-plugin-session-panel-dialog-list">
        {panels.map((entry) => {
          const key = buildNativePluginSessionPanelKey(entry);
          return (
            <Button key={key} type="button" variant="outline" size="sm" aria-pressed={key === id} onClick={() => setSelection(key)}>
              {entry.title}
            </Button>
          );
        })}
      </div>
      {panel && id ? (
        <NativePluginPanelPane
          key={id}
          displayOnly
          tab={{
            id,
            type: "native-plugin-panel",
            parentSessionId: target.sessionId,
            workspacePath: target.workspacePath,
            ...(target.workspaceIdentity ? { workspaceIdentity: target.workspaceIdentity } : {}),
            ...(target.remoteSessionId ? { remoteSessionId: target.remoteSessionId } : {}),
            contributionId: panel.contributionId,
            pluginId: panel.pluginId,
            title: panel.title,
          }}
        />
      ) : null}
    </>
  );
}

export function NativePluginSessionPanelDialog() {
  const { intl } = useZCodeIntl();
  const request = useSyncExternalStore(
    subscribeNativePluginSessionPanelDialog,
    getCurrentNativePluginSessionPanelDialog,
    getCurrentNativePluginSessionPanelDialog,
  );
  if (!request) return null;
  return (
    <Dialog open onOpenChange={(open) => { if (!open) closeNativePluginSessionPanelDialog(request.requestId); }}>
      <DialogContent className="flex max-h-[85dvh] flex-col overflow-y-auto sm:max-w-xl">
        <div data-testid="native-plugin-session-panel-dialog" className="flex min-h-0 flex-col gap-4">
          <DialogHeader>
            <DialogTitle>{intl.formatMessage({ id: "nativePluginSessionPanel.menuItem" })}</DialogTitle>
            {request.target.title ? <DialogDescription>{request.target.title}</DialogDescription> : null}
          </DialogHeader>
          <ScopedErrorBoundary scope="native-plugin-session-panel" resetKeys={[request.requestId]} variant="inline">
            <SessionPanelBody key={request.requestId} target={request.target} />
          </ScopedErrorBoundary>
        </div>
      </DialogContent>
    </Dialog>
  );
}
