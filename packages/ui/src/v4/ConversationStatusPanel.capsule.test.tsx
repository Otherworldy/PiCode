import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PlanState } from "@picode/shared/picode-protocol-v4";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import { ConversationStatusPanel } from "./ConversationStatusPanel.js";

/**
 * 会话状态胶囊的原生插件挂载点（见 docs/specs/picode-native-plugin-session-capsule.md）：
 * 入口在收起态胶囊里，正文在展开面板里。没有胶囊贡献时两处都不渲染，
 * 也不改变既有摘要行与内置区块，更没有宿主服务上下文时的崩溃。
 *
 * 展开态的判定按**真实渲染状态**：`auto` 下窄屏由容器查询隐藏展开区（宽度为 0），
 * 此时即使目录宣告可用也不得列举、打开或观察插件。
 */
const listCalls = vi.hoisted(() => [] as Array<Record<string, unknown>>);
const snapshotCalls = vi.hoisted(() => [] as Array<Record<string, unknown>>);
const capsuleSlotsEnabled = vi.hoisted(() => ({ value: false }));
const servicesAvailable = vi.hoisted(() => ({ value: false }));

vi.mock("@/hooks/useServices.js", () => ({
  useOptionalServices: () => (servicesAvailable.value ? {} : undefined),
}));
vi.mock("@picode/plugin-sdk", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@picode/plugin-sdk")>();
  return {
    ...actual,
    getPluginUiSlot: (id: string) => {
      const slot = actual.getPluginUiSlot(id);
      const capsule =
        id === "session.capsule.entry" ||
        id === "session.capsule.body" ||
        id === "session.capsule.section";
      return slot && capsule ? { ...slot, supported: capsuleSlotsEnabled.value } : slot;
    },
  };
});
vi.mock("@/native-plugin-panel/hooks/useNativePluginPanel.js", () => ({
  useNativePluginPanelList: (input: Record<string, unknown>) => {
    listCalls.push(input);
    return { loading: false, panels: [] };
  },
  useNativePluginPanelSnapshot: (input: Record<string, unknown>) => {
    snapshotCalls.push(input);
    return {
      invoke: () => Promise.resolve({ code: "plugin_capability_unavailable", status: "rejected" }),
      loading: false,
      snapshot: null,
      status: "unavailable",
    };
  },
}));
vi.mock("@/native-plugin-panel/components/NativePluginPanelContent.js", () => ({
  NativePluginPanelContent: () => null,
}));

afterEach(() => {
  listCalls.length = 0;
  snapshotCalls.length = 0;
  capsuleSlotsEnabled.value = false;
  servicesAvailable.value = false;
});

/** 用例显式设置目录装配位与宿主服务上下文。 */
function withMountedServices(run: () => void): void {
  servicesAvailable.value = true;
  capsuleSlotsEnabled.value = true;
  try {
    run();
  } finally {
    servicesAvailable.value = false;
    capsuleSlotsEnabled.value = false;
  }
}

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
    expect(html).not.toContain('data-testid="native-plugin-capsule-sections"');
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
    // 展开区块随展开自动挂载，但目录未宣告可用且没有贡献时必须整块为空。
    expect(html).not.toContain('data-testid="native-plugin-capsule-sections"');
  });

  it("自动模式窄屏隐藏时即使目录可用也不列举展开区块", () => {
    withMountedServices(() => {
      const html = render(
        <ConversationStatusPanel
          parentSessionId="session-1"
          plan={plan([{ content: "Step 1", id: "1", status: "inProgress" }])}
          workspacePath="D:/Study/Code/Github/ZCode"
        />,
      );
      // 服务上下文与目录装配位都接通了，但展开区在窄屏被 CSS 隐藏：
      // 入口照旧列举（它就在可见的摘要行旁），展开区块与正文一律不发请求。
      expect(listCalls.map((call) => call.slot)).toContain("session.capsule.entry");
      expect(listCalls.filter((call) => call.slot === "session.capsule.section")).toEqual([]);
      expect(snapshotCalls).toEqual([]);
      expect(html).not.toContain('data-testid="native-plugin-capsule-sections"');
      expect(html).not.toContain('data-testid="native-plugin-capsule-body"');
    });
  });

  it("显式展开的胶囊按 session.capsule.section 列举一次展开区块", () => {
    withMountedServices(() => {
      render(
        <ConversationStatusPanel
          parentSessionId="session-1"
          plan={plan([{ content: "Step 1", id: "1", status: "inProgress" }])}
          summaryPanelVariantOverride="panel"
          workspacePath="D:/Study/Code/Github/ZCode"
        />,
      );
    });
    expect(listCalls.filter((call) => call.slot === "session.capsule.section")).toHaveLength(1);
    // 没有选中的入口时不打开正文：展开区块不替代入口到正文的绑定。
    expect(snapshotCalls).toEqual([]);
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
    expect(html).not.toContain('data-testid="native-plugin-capsule-sections"');
  });
});
