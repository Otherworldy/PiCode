import { ContextMenuItem } from "@/components/ui/context-menu.js";
import { useOptionalServices } from "@/hooks/useServices.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { openNativePluginSessionPanelDialog } from "../app/sessionPanelDialogStore.js";
import type { NativePluginSessionPanelTarget } from "../contract.js";
import { isNativePluginSessionPanelScopeSupported } from "../domain/sessionPanelEntry.js";

export const TID_NATIVE_PLUGIN_SESSION_PANEL_MENU_ITEM = "native-plugin-session-panel-menu-item";

export function NativePluginSessionPanelMenuItem({
  target,
  Item = ContextMenuItem,
}: {
  target: NativePluginSessionPanelTarget;
  Item?: React.ComponentType<{
    children: React.ReactNode;
    "data-testid"?: string;
    onSelect?: () => void;
  }>;
}) {
  const services = useOptionalServices();
  const { intl } = useZCodeIntl();
  if (!services || !isNativePluginSessionPanelScopeSupported(target)) return null;
  return (
    <Item
      data-testid={TID_NATIVE_PLUGIN_SESSION_PANEL_MENU_ITEM}
      onSelect={() => { openNativePluginSessionPanelDialog(target); }}
    >
      {intl.formatMessage({ id: "nativePluginSessionPanel.menuItem" })}
    </Item>
  );
}
