import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import enUS from "@/i18n/locales/en-US.js";
import type { NativePluginUiNode } from "../contract.js";
import { NativePluginUiForm } from "./NativePluginUiForm.js";
import { NativePluginUiInteractionStatus } from "./NativePluginUiInteractionStatus.js";
import { NativePluginUiView } from "./NativePluginUiView.js";
import type { NativePluginUiRuntime } from "./nativePluginUiRuntime.js";

/**
 * 静态渲染覆盖结构与无障碍边界。交互时序由 domain 层单测覆盖：
 * 该包没有 DOM 环境，因此这里只断言「渲染期不调用、禁用态与播报存在」。
 */
function render(children: ReactNode): string {
  return renderToStaticMarkup(
    <ZCodeIntlProvider initialLocale="en-US">{children}</ZCodeIntlProvider>,
  );
}

function createRuntime(input: {
  available: boolean;
  reason?: "pending" | "not-authorized";
  invoke?: NativePluginUiRuntime["invoke"];
}): NativePluginUiRuntime {
  return {
    invoke: input.invoke ?? vi.fn(),
    resolve: () =>
      input.available
        ? { available: true }
        : { available: false, reason: input.reason ?? "not-authorized" },
  };
}

const formNode: NativePluginUiNode = {
  fields: [
    { id: "name", title: "Name" },
    { id: "count", title: "Count", type: "number" },
    { id: "enabled", title: "Enabled", type: "boolean" },
  ],
  submitAction: "save",
  type: "form",
};

const fullView: NativePluginUiNode = {
  items: [
    { text: "Build finished", type: "text" },
    { label: "healthy", tone: "warning", type: "status" },
    { columns: ["step", "duration"], rows: [["install", "12s"]], type: "table" },
    { lines: ["line 1", "line 2"], type: "log" },
    formNode,
    { action: "refresh", title: "Refresh", type: "button" },
  ],
  type: "list",
};

describe("native plugin ui view", () => {
  it("渲染全部获批节点类型，并保持来源标注与空闲相位", () => {
    const markup = render(
      <NativePluginUiView
        allowedActions={["refresh", "save"]}
        onInvoke={vi.fn()}
        pluginLabel="sample"
        view={fullView}
      />,
    );
    expect(markup).toContain('data-phase="idle"');
    const fromLabel = enUS["pluginUi.native.from"] ?? "";
    expect(markup).toContain(`aria-label="${fromLabel.replace("{name}", "sample")}"`);
    expect(markup).toContain("Build finished");
    expect(markup).toContain("healthy");
    expect(markup).toContain('scope="col"');
    expect(markup).toContain("12s");
    expect(markup).toContain('role="log"');
    expect(markup).toContain("line 2");
    expect(markup).toContain(enUS["pluginUi.native.submit"]);
    expect(markup).toContain("Refresh");
    expect(markup).not.toContain(enUS["pluginUi.native.blocked.notAuthorized"]);
    expect(markup).not.toContain(enUS["pluginUi.native.pending"]);
  });

  it("视图树引用未授权动作时保留文案、禁用触发且渲染期不调用回调", () => {
    const onInvoke = vi.fn();
    const markup = render(
      <NativePluginUiView allowedActions={[]} onInvoke={onInvoke} view={fullView} />,
    );
    expect(onInvoke).not.toHaveBeenCalled();
    expect(markup).toContain("Refresh");
    expect(markup).toContain(enUS["pluginUi.native.blocked.notAuthorized"]);
    expect(markup).toMatch(/<button[^>]*disabled=""[^>]*>Refresh<\/button>/);
    expect(markup).toMatch(/<button[^>]*disabled=""[^>]*>[^<]*Submit[^<]*<\/button>/);
  });

  it("在途状态下禁用整个表单并播报单飞原因", () => {
    const invoke = vi.fn();
    const markup = render(
      <NativePluginUiForm
        node={formNode}
        runtime={createRuntime({ available: false, invoke, reason: "pending" })}
      />,
    );
    expect(invoke).not.toHaveBeenCalled();
    expect(markup).toContain(enUS["pluginUi.native.blocked.pending"]);
    expect(markup).toMatch(/<button[^>]*disabled=""[^>]*>[^<]*Submit[^<]*<\/button>/);
    expect(markup).toMatch(/<input[^>]*disabled=""/);
    expect(markup).toMatch(/<label[^>]*for="[^"]+"[^>]*>Name<\/label>/);
  });

  it("字段与提交按钮带可访问标签，布尔字段走复选框", () => {
    const markup = render(
      <NativePluginUiForm node={formNode} runtime={createRuntime({ available: true })} />,
    );
    expect(markup).toContain("Name");
    // React 19 输出驼峰属性名，HTML 属性名大小写不敏感。
    expect(markup).toContain('inputMode="decimal"');
    expect(markup).toContain('data-slot="checkbox"');
    expect(markup).not.toMatch(/<button[^>]*disabled=""/);
  });

  it("失败与拒绝回执展示本地化文案和稳定错误码", () => {
    const failed = render(
      <NativePluginUiInteractionStatus
        interaction={{
          actionId: "save",
          code: "plugin_action_failed",
          phase: "failed",
          retryable: true,
          status: "error",
        }}
      />,
    );
    expect(failed).toContain(enUS["pluginUi.native.failed"]);
    expect(failed).toContain("plugin_action_failed");
    expect(failed).toContain('role="alert"');

    const rejected = render(
      <NativePluginUiInteractionStatus
        interaction={{
          actionId: "save",
          code: "plugin_action_rejected",
          phase: "failed",
          retryable: false,
          status: "rejected",
        }}
      />,
    );
    expect(rejected).toContain(enUS["pluginUi.native.rejected"]);
    expect(rejected).toContain("plugin_action_rejected");
  });

  it("在途播报使用 status 语义区域", () => {
    const markup = render(
      <NativePluginUiInteractionStatus interaction={{ actionId: "save", phase: "pending" }} />,
    );
    expect(markup).toContain('role="status"');
    expect(markup).toContain(enUS["pluginUi.native.pending"]);
  });
});
