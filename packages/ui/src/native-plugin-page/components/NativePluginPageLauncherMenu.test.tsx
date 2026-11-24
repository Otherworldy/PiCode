import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import { NativePluginPageLauncherMenu } from "./NativePluginPageLauncherMenu.js";

function render(props: Parameters<typeof NativePluginPageLauncherMenu>[0]): string {
  return renderToStaticMarkup(
    <ZCodeIntlProvider initialLocale="en-US">
      <NativePluginPageLauncherMenu {...props} />
    </ZCodeIntlProvider>,
  );
}

describe("原生插件页面菜单内容", () => {
  it("空闲状态给出中性空说明，不提示错误", () => {
    const markup = render({
      listState: { pages: [], status: "idle" },
      notice: null,
      onSelect: () => {},
    });
    expect(markup).toContain("No plugin pages available");
    expect(markup).not.toContain('data-testid="native-plugin-page-notice"');
  });

  it("不可用与打开失败共用同一个中性提示位", () => {
    expect(
      render({
        listState: { pages: [], status: "ready" },
        notice: "unavailable",
        onSelect: () => {},
      }),
    ).toContain('data-testid="native-plugin-page-notice"');
    const failed = render({
      listState: { pages: [], status: "failed" },
      notice: "failed",
      onSelect: () => {},
    });
    expect(failed).toContain("Could not open this plugin page.");
  });
});
