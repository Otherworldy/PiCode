import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { PlanState } from "@picode/shared/picode-protocol-v4";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import { ConversationStatusPanel } from "./ConversationStatusPanel.js";

/**
 * 会话状态胶囊的原生插件挂载点（见 docs/specs/picode-native-plugin-session-capsule.md）：
 * 入口在收起态胶囊里，正文在展开面板里。没有胶囊贡献时两处都不渲染，
 * 也不改变既有摘要行与内置区块，更没有宿主服务上下文时的崩溃。
 */
function plan(items: PlanState["items"]): PlanState {
  return { items, updatedAt: 1_700_000_000_000 };
}

function render(node: React.ReactNode): string {
  return renderToStaticMarkup(
    <ZCodeIntlProvider initialLocale="zh-CN">
      <TooltipProvider>{node}</TooltipProvider>
    </ZCodeIntlProvider>,
  );
}

describe("ConversationStatusPanel 胶囊插件挂载", () => {
  it("没有胶囊贡献时保留既有摘要行，不渲染插件入口与正文", () => {
    const html = render(
      <ConversationStatusPanel
        parentSessionId="session-1"
        plan={plan([{ content: "Step 1", id: "1", status: "inProgress" }])}
        summaryPanelVariantOverride="mini"
        workspacePath="D:/Study/Code/Github/ZCode"
      />,
    );
    expect(html).toContain("Step 1");
    expect(html).not.toContain('data-testid="native-plugin-capsule-entry"');
    expect(html).not.toContain('data-testid="native-plugin-capsule-body"');
  });

  it("展开态同样在没有胶囊贡献时保持原样", () => {
    const html = render(
      <ConversationStatusPanel
        parentSessionId="session-1"
        plan={plan([{ content: "Step 1", id: "1", status: "inProgress" }])}
        summaryPanelVariantOverride="panel"
        workspacePath="D:/Study/Code/Github/ZCode"
      />,
    );
    expect(html).toContain("待办");
    expect(html).not.toContain('data-testid="native-plugin-capsule-entry"');
    expect(html).not.toContain('data-testid="native-plugin-capsule-body"');
  });

  it("草稿态（无会话）不挂载胶囊插件区域", () => {
    const html = render(
      <ConversationStatusPanel
        plan={plan([{ content: "Step 1", id: "1", status: "inProgress" }])}
        summaryPanelVariantOverride="mini"
        workspacePath="D:/Study/Code/Github/ZCode"
      />,
    );
    expect(html).toContain("Step 1");
    expect(html).not.toContain('data-testid="native-plugin-capsule-entry"');
  });
});
