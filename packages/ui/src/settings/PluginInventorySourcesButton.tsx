import { Settings2 } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";

/** 打开「插件来源」管理弹窗的工具条按钮；出现位置由使用方决定。 */
export function PluginInventorySourcesButton({
  onManageSources,
}: {
  onManageSources?: () => void;
}) {
  const { intl } = useZCodeIntl();
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      data-testid="picode-plugin-store-sources-open"
      disabled={!onManageSources}
      onClick={onManageSources}
    >
      <Settings2 aria-hidden="true" />
      {intl.formatMessage({ id: "settings.plugins.picode.sourcesTitle" })}
    </Button>
  );
}
