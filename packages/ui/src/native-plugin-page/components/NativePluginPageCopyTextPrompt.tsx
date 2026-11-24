import type { MouseEvent } from "react";
import { Button } from "@/components/ui/button.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";

/** 确认条里展示的文本长度上限；只影响预览，写入剪贴板的仍是完整文本。 */
export const NATIVE_PLUGIN_PAGE_COPY_TEXT_PREVIEW_MAX_CHARS = 200;

export interface NativePluginPageCopyTextPromptProps {
  /** 执行器进行中：确认按钮禁用，不接受第二次手势。 */
  busy: boolean;
  /** 插件请求复制的文本；确认条只预览前若干个字符。 */
  text: string;
  /** 宿主按钮的真实点击；调用方必须先核对 `event.nativeEvent.isTrusted`。 */
  onConfirm(event: MouseEvent<HTMLButtonElement>): void;
  /** 用户放弃这次复制：结算为 `rejected` / `gesture-missing`。 */
  onDismiss(): void;
}

/**
 * 宿主自己的复制文本确认条：页面既能要求写入剪贴板，用户就必须先看见「要复制什么」并自己点一次。
 * 组件不写剪贴板：写入只在受信点击的调用栈里由执行器完成。
 */
export function NativePluginPageCopyTextPrompt({
  busy,
  onConfirm,
  onDismiss,
  text,
}: NativePluginPageCopyTextPromptProps) {
  const { intl } = useZCodeIntl();
  const preview =
    text.length > NATIVE_PLUGIN_PAGE_COPY_TEXT_PREVIEW_MAX_CHARS
      ? `${text.slice(0, NATIVE_PLUGIN_PAGE_COPY_TEXT_PREVIEW_MAX_CHARS)}…`
      : text;
  return (
    <div
      aria-live="polite"
      className="absolute inset-x-2 bottom-2 z-10 flex min-w-0 flex-col gap-1.5 rounded-md border border-border bg-background px-2 py-1.5 text-ui-sm [app-region:no-drag]"
      data-busy={busy ? "true" : undefined}
      data-testid="native-plugin-page-copy-text"
      role="group"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1 truncate">
          {intl.formatMessage({ id: "nativePluginPage.copyText.prompt" })}
        </span>
        <Button
          data-testid="native-plugin-page-copy-text-cancel"
          disabled={busy}
          onClick={onDismiss}
          size="sm"
          type="button"
          variant="ghost"
        >
          {intl.formatMessage({ id: "nativePluginPage.copyText.cancel" })}
        </Button>
        <Button
          data-testid="native-plugin-page-copy-text-confirm"
          disabled={busy}
          onClick={onConfirm}
          size="sm"
          type="button"
        >
          {intl.formatMessage({ id: "nativePluginPage.copyText.confirm" })}
        </Button>
      </div>
      <code
        className="max-h-24 overflow-auto whitespace-pre-wrap break-all rounded bg-muted px-1.5 py-1 font-mono text-ui-xs"
        data-testid="native-plugin-page-copy-text-preview"
      >
        {preview}
      </code>
    </div>
  );
}
