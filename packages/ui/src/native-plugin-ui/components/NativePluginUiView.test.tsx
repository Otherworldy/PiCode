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

  it("禁用未选择的必填表单，并仅在宿主提供回调时渲染取消按钮", () => {
    const view: NativePluginUiNode = {
      type: "form",
      cancelTitle: { $i18n: { "en-US": "Dismiss form" } },
      fields: [{
        id: "model", title: "Model", type: "select", required: true,
        options: { $bind: "options" }, defaultValue: { $bind: "selected" },
      }],
      submitAction: "save",
      submitTitle: "Save model",
    };
    const onCancel = vi.fn();
    const props = { allowedActions: ["save"], onInvoke: vi.fn(), view };
    const empty = render(<NativePluginUiView {...props} onCancel={onCancel} />);
    expect(empty).toMatch(/<button[^>]*disabled=""[^>]*>Save model<\/button>/);
    expect(empty).toMatch(/<button[^>]*type="button"[^>]*>Dismiss form<\/button>/);
    expect(onCancel).not.toHaveBeenCalled();
    const loaded = render(<NativePluginUiView {...props} state={{
      options: [{ value: "a", label: "Model A" }], selected: "a",
    }} />);
    expect(loaded).not.toContain("Dismiss form");
    expect(loaded).not.toMatch(/<button[^>]*disabled=""[^>]*>Save model<\/button>/);
    expect(loaded).toContain('role="combobox"');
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

  it("支持动态 $bind 绑定、each 列表迭代、when 条件与流式日志视图", () => {
    const dynamicView: NativePluginUiNode = {
      type: "column",
      gap: "sm",
      children: [
        {
          type: "row",
          children: [
            { type: "badge", label: { $bind: "summary.label", fallback: "0" }, tone: "success" },
            { type: "text", text: { $bind: "missing", fallback: "hidden-when-false" }, when: { $bind: "visible" } },
          ],
        },
        {
          type: "list",
          each: { $bind: "processes" },
          emptyText: "No running processes",
          template: {
            type: "row",
            children: [
              { type: "text", text: { $bind: "$item.name" } },
              {
                type: "button",
                title: "Stop",
                action: "stop",
                params: { id: { $bind: "$item.id" } },
              },
            ],
          },
        },
        { type: "log", streamId: { $bind: "activeStream" }, maxLines: 2 },
      ],
    };
    const markup = render(
      <NativePluginUiView
        allowedActions={["stop"]}
        onInvoke={vi.fn()}
        state={{
          summary: { label: "2 running" },
          visible: false,
          processes: [{ id: "p-1", name: "vite dev" }],
          activeStream: "proc-p-1",
        }}
        streams={{ "proc-p-1": "booting\nready\nlistening\n" }}
        view={dynamicView}
      />,
    );
    expect(markup).toContain("2 running");
    expect(markup).not.toContain("hidden-when-false");
    expect(markup).toContain("vite dev");
    expect(markup).toContain("Stop");
    expect(markup).toContain("ready");
    expect(markup).toContain("listening");
    expect(markup).not.toContain("booting");
    // 严格遵守 text-ui-* 规范，不使用内置 text-xs/text-sm/text-base
    expect(markup).not.toMatch(/\btext-(?:xs|sm|base)\b/);
  });

  it("支持 icon、compact row/button、elapsedSince 与 panel 满高日志模式", () => {
    const nowView: NativePluginUiNode = {
      type: "column",
      gap: "xs",
      children: [
        {
          type: "row",
          density: "item",
          align: "start",
          action: "selectProcess",
          openSurface: { surfaceId: "process-logs", params: { id: { $bind: "$item.id" } } },
          children: [
            { type: "icon", name: "terminal", tone: "subtle" },
            {
              type: "column",
              gap: "xs",
              grow: true,
              children: [
                { type: "text", text: "tick-clock", clamp: 2 },
                {
                  type: "row",
                  justify: "between",
                  children: [
                    { type: "text", elapsedSince: { $bind: "startedAt" }, tone: "subtle" },
                    {
                      type: "button",
                      title: "Stop",
                      action: "stop",
                      tone: "ghost",
                      size: "xs",
                      icon: "stop",
                    },
                  ],
                },
              ],
            },
          ],
        },
        {
          type: "log",
          presentation: "panel",
          running: true,
          lines: ["2026-11-26 09:22:08"],
        },
      ],
    };
    const markup = render(
      <NativePluginUiView
        allowedActions={["selectProcess", "stop"]}
        onInvoke={vi.fn()}
        state={{ startedAt: Date.now() - 14_000 }}
        view={nowView}
      />,
    );
    expect(markup).toContain("tick-clock");
    expect(markup).toContain("lucide-square-terminal");
    expect(markup).toContain("lucide-square");
    expect(markup).toContain("2026-11-26 09:22:08");
    expect(markup).toContain("Running");
    expect(markup).not.toContain(`>${enUS["pluginUi.native.log"]}<`);
    expect(markup).not.toMatch(/\btext-(?:xs|sm|base)\b/);
  });

  it("按界面语言解析 $i18n 模板插值、动态绑定 $i18n 状态及表单字段", () => {
    const i18nView: NativePluginUiNode = {
      type: "column",
      children: [
        {
          type: "text",
          text: {
            $i18n: { "en-US": "{count} running", "zh-CN": "{count} 个运行中" },
            params: { count: { $bind: "runningCount", fallback: 0 } },
          },
        },
        {
          type: "text",
          text: {
            $bind: "activeTitle",
            fallback: { $i18n: { "en-US": "No processes", "zh-CN": "暂无进程" } },
          },
        },
        {
          type: "button",
          title: { $bind: "chipSummary" },
          action: "stop",
        },
        {
          type: "button",
          title: { $i18n: { "en-US": "Stop", "zh-CN": "停止" } },
          action: "stop",
        },
      ],
    };
    const state = {
      runningCount: 2,
      chipSummary: { $i18n: { "en-US": "clock (failed)", "zh-CN": "clock (已失败)" } },
    };
    const zhHtml = renderToStaticMarkup(
      <ZCodeIntlProvider initialLocale="zh-CN">
        <NativePluginUiView allowedActions={["stop"]} onInvoke={vi.fn()} state={state} view={i18nView} />
      </ZCodeIntlProvider>,
    );
    expect(zhHtml).toContain("2 个运行中");
    expect(zhHtml).toContain("暂无进程");
    expect(zhHtml).toContain("clock (已失败)");
    expect(zhHtml).toContain("停止");

    const enHtml = renderToStaticMarkup(
      <ZCodeIntlProvider initialLocale="en-US">
        <NativePluginUiView allowedActions={["stop"]} onInvoke={vi.fn()} state={state} view={i18nView} />
      </ZCodeIntlProvider>,
    );
    expect(enHtml).toContain("2 running");
    expect(enHtml).toContain("No processes");
    expect(enHtml).toContain("clock (failed)");
    expect(enHtml).toContain("Stop");
  });

  it("支持按钮 active 动态选中态绑定以高亮当前切换项", () => {
    const view: NativePluginUiNode = {
      type: "list",
      direction: "row",
      each: { $bind: "processes" },
      template: {
        type: "button",
        title: { $bind: "$item.name" },
        action: "selectProcess",
        tone: "ghost",
        size: "xs",
        active: { $bind: "$item.selected" },
      },
    };
    const html = render(
      <NativePluginUiView
        allowedActions={["selectProcess"]}
        onInvoke={vi.fn()}
        state={{
          processes: [
            { name: "proc-1", selected: false },
            { name: "proc-2", selected: true },
          ],
        }}
        view={view}
      />,
    );
    expect(html).toContain('aria-pressed="false"');
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('data-active="true"');
    expect(html).toContain("bg-selected");
  });
});
