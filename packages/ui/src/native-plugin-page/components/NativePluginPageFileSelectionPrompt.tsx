import type { MouseEvent } from "react";
import { Button } from "@/components/ui/button.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";

export interface NativePluginPageFileSelectionPromptProps {
  /** 执行器进行中：确认按钮禁用，不接受第二次手势。 */
  busy: boolean;
  /** 宿主按钮的真实点击；调用方必须先核对 `event.nativeEvent.isTrusted`。 */
  onConfirm(event: MouseEvent<HTMLButtonElement>): void;
  /** 用户放弃这次选择：结算为 `cancelled(selection)`。 */
  onDismiss(): void;
}

/**
 * 宿主自己的文件选择确认条：只宣告「页面请求选择文件」，确认与取消都由宿主按钮完成。
 * 组件不创建 `<input type="file">`，选择框只在受信点击的调用栈里由执行器打开。
 */
export function NativePluginPageFileSelectionPrompt({
  busy,
  onConfirm,
  onDismiss,
}: NativePluginPageFileSelectionPromptProps) {
  const { intl } = useZCodeIntl();
  return (
    <div
      aria-live="polite"
      className="absolute inset-x-2 bottom-2 z-10 flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-border bg-background px-2 py-1.5 text-ui-sm [app-region:no-drag]"
      data-busy={busy ? "true" : undefined}
      data-testid="native-plugin-page-select-file"
      role="group"
    >
      <span className="min-w-0 flex-1 truncate">
        {intl.formatMessage({ id: "nativePluginPage.selectFile.prompt" })}
      </span>
      <Button
        data-testid="native-plugin-page-select-file-cancel"
        disabled={busy}
        onClick={onDismiss}
        size="sm"
        type="button"
        variant="ghost"
      >
        {intl.formatMessage({ id: "nativePluginPage.selectFile.cancel" })}
      </Button>
      <Button
        data-testid="native-plugin-page-select-file-confirm"
        disabled={busy}
        onClick={onConfirm}
        size="sm"
        type="button"
      >
        {intl.formatMessage({ id: "nativePluginPage.selectFile.confirm" })}
      </Button>
    </div>
  );
}
