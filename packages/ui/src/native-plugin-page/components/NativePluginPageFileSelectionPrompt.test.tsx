import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import { NativePluginPageFileSelectionPrompt } from "./NativePluginPageFileSelectionPrompt.js";

function render(overrides: { busy?: boolean } = {}): string {
  return renderToStaticMarkup(
    <ZCodeIntlProvider initialLocale="en-US">
      <NativePluginPageFileSelectionPrompt
        busy={overrides.busy ?? false}
        onConfirm={() => {}}
        onDismiss={() => {}}
      />
    </ZCodeIntlProvider>,
  );
}

describe("原生插件页 select-file 确认条", () => {
  it("宿主自己的确认与取消按钮，不用页面里的元素", () => {
    const markup = render();
    expect(markup).toContain('data-testid="native-plugin-page-select-file"');
    expect(markup).toContain('data-testid="native-plugin-page-select-file-confirm"');
    expect(markup).toContain('data-testid="native-plugin-page-select-file-cancel"');
    expect(markup).toContain("Choose file");
    expect(markup).toContain("Cancel");
    expect(markup).toContain('type="button"');
    // 选择框只在受信点击里创建，静态输出里没有文件输入。
    expect(markup).not.toContain("<input");
    // 只用设计系统的字号刻度。
    expect(markup).not.toMatch(/text-(?:xs|sm|base|lg)\b/);
  });

  it("执行期间禁用确认按钮，不派发第二个手势", () => {
    const markup = render({ busy: true });
    expect(markup).toContain("disabled");
    expect(markup).toContain('data-busy="true"');
  });
});
