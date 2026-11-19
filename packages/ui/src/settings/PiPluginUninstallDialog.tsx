import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { PluginUninstallConfirmDialog } from "@/settings/PluginUninstallConfirmDialog.js";

/** Pi 插件卸载确认：与原生共用弹窗形态，只换后果说明（Pi 需要重载会话，原生要清缓存与数据目录）。 */
export function PiPluginUninstallDialog({
  open,
  name,
  pending,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  name: string;
  pending: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { intl } = useZCodeIntl();
  return (
    <PluginUninstallConfirmDialog
      open={open}
      pluginName={name}
      pending={pending}
      description={intl.formatMessage({
        id: "settings.plugins.pi.uninstall.confirmDescription",
      })}
      pendingLabelId="settings.plugins.pi.uninstalling"
      onCancel={onCancel}
      onConfirm={onConfirm}
    />
  );
}
