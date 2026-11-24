import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebBootstrapErrorScreen } from "./webBootstrapErrorScreen.js";

type Props = { title?: string; message: string; showRetry?: boolean };

function render(props: Props, language = "zh-CN"): string {
  vi.stubGlobal("navigator", { language });
  return renderToStaticMarkup(<WebBootstrapErrorScreen {...props} />);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("WebBootstrapErrorScreen", () => {
  it("通用启动失败：默认标题 + 重试按钮保持不变", () => {
    const zh = render({ message: "Failed to connect to ws://host/ws" });
    expect(zh).toContain("Web 启动失败");
    expect(zh).toContain("Failed to connect to ws://host/ws");
    expect(zh).toContain("<button");
    expect(zh).toContain("重试");

    const en = render({ message: "boom" }, "en-US");
    expect(en).toContain("Web bootstrap failed");
    expect(en).toContain("Retry");
  });

  it("终态标题可覆盖，且不再写「Web 启动失败」", () => {
    const zh = render({ title: "连接已断开", message: "手机配对已断开。" });
    expect(zh).toContain("连接已断开");
    expect(zh).not.toContain("Web 启动失败");

    const en = render({ title: "Connection ended", message: "The pairing has ended." }, "en-US");
    expect(en).toContain("Connection ended");
    expect(en).not.toContain("Web bootstrap failed");
  });

  it("配对结束 / 被接管：没有重试入口", () => {
    for (const message of [
      "手机配对已断开。请在桌面重新打开「手机远程控制」并重新扫码。",
      "另一台设备用同一配对接管了连接，这台设备已停止重连。需要继续使用请重新扫码。",
    ]) {
      const html = render({ title: "连接已断开", message, showRetry: false });
      expect(html).toContain("连接已断开");
      expect(html).not.toContain("<button");
      expect(html).not.toContain("Retry");
    }
  });

  it("重试耗尽：保留重试按钮，点击才重新加载", () => {
    const zh = render({
      title: "连接已断开",
      message: "和桌面的连接暂时断开，重试也没能恢复。请确认桌面仍在运行后重新加载。",
      showRetry: true,
    });
    expect(zh).toContain("连接已断开");
    expect(zh).toContain("<button");
    expect(zh).toContain("重试");

    const en = render(
      {
        title: "Connection ended",
        message: "Could not reconnect to the desktop.",
        showRetry: true,
      },
      "en-US",
    );
    expect(en).toContain("Retry");
  });
});
