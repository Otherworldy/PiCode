import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";

// 卸载是破坏性的彻底清除（缓存 + data 目录 + config 残留），UI 各入口共用同一个确认弹窗，
// 文案与行为保持一致，避免「已安装」与「市场」两个面板各写一份。
export function PluginUninstallConfirmDialog({
  open,
  pluginName,
  pending,
  onCancel,
  onConfirm,
  description,
  pendingLabelId,
}: {
  open: boolean;
  pluginName: string;
  pending: boolean;
  onCancel: () => void;
  onConfirm: () => void;
  /** 不同来源的卸载后果不同（Pi 需要重载会话，原生要清缓存与数据目录），只有说明这段换文案。 */
  description?: string;
  /** 卸载进行中时替换主按钮文案，例如「卸载中…」。 */
  pendingLabelId?: string;
}) {
  const { intl } = useZCodeIntl();
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onCancel();
      }}
    >
      <AlertDialogContent data-testid="plugin-store-uninstall-dialog">
        <AlertDialogHeader>
          <AlertDialogTitle>
            {intl.formatMessage(
              { id: "settings.plugins.uninstall.confirmTitle" },
              { name: pluginName },
            )}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {description ??
              intl.formatMessage({ id: "settings.plugins.uninstall.confirmDescription" })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          {/* 按钮尺寸与快捷键提示对齐全局确认框（ConfirmDialogHost）：h-9、等宽、esc / ⏎。 */}
          <AlertDialogCancel
            type="button"
            data-testid="plugin-store-uninstall-cancel"
            disabled={pending}
            className="h-9 justify-between gap-3 px-4 sm:min-w-28"
          >
            <span>{intl.formatMessage({ id: "common.cancel" })}</span>
            <span className="font-mono text-ui-base text-foreground-subtle">esc</span>
          </AlertDialogCancel>
          <AlertDialogAction
            type="button"
            autoFocus
            data-testid="plugin-store-uninstall-confirm"
            variant="destructive"
            disabled={pending}
            className="h-9 justify-between gap-3 px-4 sm:min-w-32"
            onClick={(event) => {
              // 阻止 Radix 默认在点击 action 后关闭弹窗；卸载是异步操作，等结果再由父组件收起。
              event.preventDefault();
              onConfirm();
            }}
          >
            <span>
              {intl.formatMessage({
                id:
                  pending && pendingLabelId ? pendingLabelId : "settings.plugins.uninstall.confirm",
              })}
            </span>
            <span className="text-ui-base text-destructive-foreground/60">⏎</span>
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
