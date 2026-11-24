import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import {
  NATIVE_PLUGIN_PAGE_COPY_TEXT_PREVIEW_MAX_CHARS,
  NativePluginPageCopyTextPrompt,
} from "./NativePluginPageCopyTextPrompt.js";

function render(text: string, busy = false): string {
  return renderToStaticMarkup(
    <ZCodeIntlProvider initialLocale="en-US">
      <NativePluginPageCopyTextPrompt
        busy={busy}
        onConfirm={() => undefined}
        onDismiss={() => undefined}
        text={text}
      />
    </ZCodeIntlProvider>,
  );
}

describe("NativePluginPageCopyTextPrompt", () => {
  it("宿主自己的确认条：预览文本 + 取消/复制两个按钮", () => {
    const markup = render("hello");
    expect(markup).toContain('data-testid="native-plugin-page-copy-text"');
    expect(markup).toContain("hello");
    expect(markup).toContain('data-testid="native-plugin-page-copy-text-confirm"');
    expect(markup).toContain('data-testid="native-plugin-page-copy-text-cancel"');
    // 组件自身不写剪贴板，也不含任何隐藏表单或可执行输入。
    expect(markup).not.toContain("<input");
    expect(markup).not.toContain("<textarea");
  });

  it("长文本只截断预览，不截断真正复制的文本", () => {
    const text = "a".repeat(NATIVE_PLUGIN_PAGE_COPY_TEXT_PREVIEW_MAX_CHARS + 10);
    const markup = render(text);
    expect(markup).toContain(`${"a".repeat(NATIVE_PLUGIN_PAGE_COPY_TEXT_PREVIEW_MAX_CHARS)}…`);
    expect(markup).not.toContain(text);
  });

  it("执行中把按钮置为禁用，避免第二次手势", () => {
    const markup = render("hello", true);
    expect(markup).toContain('data-busy="true"');
    expect((markup.match(/disabled/gu) ?? []).length).toBeGreaterThanOrEqual(2);
  });
});
