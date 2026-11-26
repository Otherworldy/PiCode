import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import type { NativePluginUiNode } from "../contract.js";
import { NativePluginUiView } from "./NativePluginUiView.js";

function render(view: NativePluginUiNode, state: Record<string, unknown>) {
  return renderToStaticMarkup(
    <ZCodeIntlProvider initialLocale="zh-CN">
      <NativePluginUiView allowedActions={[]} onInvoke={vi.fn()} state={state} view={view} />
    </ZCodeIntlProvider>,
  );
}

describe("native plugin ui collapsible + stepGlyph + strikethrough", () => {
  it("renders capsule section collapsible with TodoStepGlyph states and completed strikethrough", () => {
    const view: NativePluginUiNode = {
      type: "collapsible",
      variant: "section",
      defaultOpen: true,
      header: { type: "text", text: "计划进度", tone: "subtle" },
      body: {
        type: "list",
        gap: "none",
        each: { $bind: "steps" },
        template: {
          type: "row",
          gap: "sm",
          align: "start",
          density: "item",
          children: [
            { type: "stepGlyph", status: { $bind: "$item.status", fallback: "pending" } },
            {
              type: "text",
              text: { $bind: "$item.title" },
              strikethrough: { $bind: "$item.isCompleted", fallback: false },
            },
          ],
        },
      },
    };
    const html = render(view, {
      steps: [
        { title: "已完成项", status: "completed", isCompleted: true },
        { title: "进行中项", status: "in_progress", isCompleted: false },
        { title: "待办项", status: "pending", isCompleted: false },
      ],
    });
    expect(html).toContain('data-plugin-ui-collapsible="section"');
    expect(html).toContain('data-open="true"');
    expect(html).toContain("计划进度");
    expect(html).toContain("bg-success");
    expect(html).toContain("todo-step-arc");
    expect(html).toContain("border-foreground-subtle");
    expect(html).toContain("line-through");
    expect(html).toContain("已完成项");
    expect(html).toContain("进行中项");
  });

  it("renders composerDrawer collapsible variant tucked above composer input", () => {
    const view: NativePluginUiNode = {
      type: "collapsible",
      variant: "composerDrawer",
      defaultOpen: false,
      header: {
        type: "row",
        gap: "sm",
        align: "center",
        children: [
          { type: "stepGlyph", status: { $bind: "activeStepStatus", fallback: "pending" } },
          { type: "text", text: { $bind: "activeStepTitle" }, clamp: 1 },
        ],
      },
      body: { type: "text", text: "Body" },
    };
    const html = render(view, {
      activeStepStatus: "in_progress",
      activeStepTitle: "实现审阅页面",
    });
    expect(html).toContain('data-plugin-ui-collapsible="composerDrawer"');
    expect(html).toContain('data-open="false"');
    expect(html).toContain("rounded-t-2xl");
    expect(html).toContain("bg-background-win-alt/90");
    expect(html).toContain("backdrop-blur-xl");
    expect(html).toContain("实现审阅页面");
  });
});
