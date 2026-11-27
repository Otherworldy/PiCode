import type { ZCodePluginDiagnostic } from "@picode/shared";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button.js";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import {
  PluginStoreAdvancedSection,
  PluginStoreDetailView,
} from "@/settings/PluginStoreDetailView.js";
import { PluginCapabilityPanel } from "@/settings/PluginCapabilityPanel.js";
import { isPluginStoreItemBusy, type PluginStoreActions } from "@/settings/PluginStoreCard.js";
import {
  canUpdatePluginItem,
  resolveItemDisplayName,
  type StorePluginItem,
} from "@/settings/pluginStoreListing.js";
import type { PluginDescribeEntry } from "@/store/pluginManagementStore.js";

/**
 * PiCode 详情抽屉：右侧贴边、整高滚动，详情页正文与商店卡片共用同一套组件，
 * 只在底部高级折叠区注入本目标的 rootPath / 诊断 / 更新入口。
 */
export function PluginDetailDrawer({
  detailItem,
  actions,
  describeEntry,
  detailWarnings,
  configuration,
  onUiCapabilitiesChanged,
  onRetryDescribe,
  onUsePrompt,
  onClose,
}: {
  detailItem: StorePluginItem | null;
  actions: PluginStoreActions;
  describeEntry?: PluginDescribeEntry;
  detailWarnings: ZCodePluginDiagnostic[];
  configuration?: ReactNode;
  onUiCapabilitiesChanged?: () => void;
  onRetryDescribe: () => void;
  onUsePrompt: (item: StorePluginItem, prompt: string) => void;
  onClose: () => void;
}) {
  const { intl, locale } = useZCodeIntl();
  return (
    <Dialog
      open={Boolean(detailItem)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      {detailItem ? (
        <DialogContent
          aria-describedby={undefined}
          data-testid="plugin-detail-drawer"
          className="top-0 right-0 left-auto block h-dvh w-full max-w-[28rem] translate-x-0 translate-y-0 overflow-y-auto rounded-none p-5 pt-12 data-open:slide-in-from-right data-closed:slide-out-to-right"
        >
          <DialogTitle className="sr-only">
            {resolveItemDisplayName(detailItem, locale)}
          </DialogTitle>
          <PluginStoreDetailView
            item={detailItem}
            actions={actions}
            describeEntry={describeEntry}
            onRetryDescribe={onRetryDescribe}
            onUsePrompt={onUsePrompt}
            hostCapabilities={
              // 宿主能力与逐项授权／撤销直接展示：授权不靠展开高级信息才发现。
              // 安装与启用状态来自库存投影，授权与可用性来自宿主能力状态。
              detailItem.info ? (
                <PluginCapabilityPanel
                  enabled={detailItem.info.enabled}
                  installed
                  pluginId={detailItem.id}
                  onUiCapabilitiesChanged={onUiCapabilitiesChanged}
                />
              ) : undefined
            }
            advanced={
              detailItem.info ? (
                <PluginStoreAdvancedSection>
                  {detailWarnings.length > 0 ? (
                    <ul className="space-y-1 text-ui-sm text-warning">
                      {detailWarnings.map((warning) => (
                        <li key={`${warning.code}:${warning.message}`}>{warning.message}</li>
                      ))}
                    </ul>
                  ) : null}
                  {detailItem.info.rootPath ? (
                    <p className="break-all text-ui-sm text-foreground-subtle">
                      {detailItem.info.rootPath}
                    </p>
                  ) : null}
                  {canUpdatePluginItem(detailItem) ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      data-testid="picode-plugin-store-detail-update"
                      disabled={isPluginStoreItemBusy(detailItem, actions)}
                      onClick={() => actions.onUpdate(detailItem.id)}
                    >
                      {intl.formatMessage({ id: "settings.plugins.detail.update" })}
                    </Button>
                  ) : null}
                </PluginStoreAdvancedSection>
              ) : undefined
            }
            configuration={configuration}
          />
        </DialogContent>
      ) : null}
    </Dialog>
  );
}
