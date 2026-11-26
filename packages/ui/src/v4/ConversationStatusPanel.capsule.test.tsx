import type { IServiceAccessor } from "@picode/services";
import type { PlanState } from "@picode/shared/picode-protocol-v4";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { ServiceProvider } from "@/hooks/useServices.js";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import {
  PluginGuiDirectoryProvider,
  type PluginGuiContribution,
  type PluginGuiSurfaceSnapshot,
} from "@/native-plugin-gui/index.js";
import { guiSurfaceKeyOf } from "@/native-plugin-gui/domain/directoryState.js";
import { ConversationStatusPanel } from "./ConversationStatusPanel.js";

function plan(items: PlanState["items"]): PlanState {
  return { items, updatedAt: 1_700_000_000_000 };
}

function render(input: {
  parentSessionId?: string;
  variant?: "mini" | "panel";
  omitPlan?: boolean;
  contributions?: PluginGuiContribution[];
  surfaces?: Record<string, PluginGuiSurfaceSnapshot>;
}): string {
  const services = {
    nativePluginGuiService: {
      request: vi.fn(async () => ({
        status: "contributions" as const,
        contributions: input.contributions ?? [],
      })),
    },
  } as unknown as IServiceAccessor;
  return renderToStaticMarkup(
    <ZCodeIntlProvider initialLocale="zh-CN">
      <ServiceProvider services={services}>
        <TooltipProvider>
          <PluginGuiDirectoryProvider
            activeSessionId={input.parentSessionId}
            initialContributions={input.contributions}
            initialSurfaces={input.surfaces}
            workspace={{ workspacePath: "D:/Study/Code/Github/ZCode" }}
          >
            <ConversationStatusPanel
              parentSessionId={input.parentSessionId}
              plan={input.omitPlan ? null : plan([{ content: "Step 1", id: "1", status: "inProgress" }])}
              summaryPanelVariantOverride={input.variant}
              workspacePath="D:/Study/Code/Github/ZCode"
            />
          </PluginGuiDirectoryProvider>
        </TooltipProvider>
      </ServiceProvider>
    </ZCodeIntlProvider>,
  );
}

describe("ConversationStatusPanel 统一胶囊插件挂载", () => {
  it("零贡献时胶囊徽章与区块均静默", () => {
    const html = render({ parentSessionId: "session-1", variant: "mini" });
    expect(html).toContain("Step 1");
    expect(html).not.toContain("plugin-badges:session.capsule.badge");
    expect(html).not.toContain("plugin-section-host:session.capsule.section");
  });

  it("展开态渲染 session.capsule.section，收起态渲染 session.capsule.badge", () => {
    const contributions: PluginGuiContribution[] = [
      {
        pluginId: "picode-process",
        contributionId: "badge",
        surfaceId: "capsule",
        slot: "session.capsule.badge",
        container: "action",
        scope: "session",
        renderer: "native",
        title: "Processes",
        actionIds: [],
        hasBackend: true,
        viewId: "v1",
      },
      {
        pluginId: "picode-process",
        contributionId: "capsule",
        surfaceId: "capsule",
        slot: "session.capsule.section",
        container: "section",
        scope: "session",
        renderer: "native",
        title: "Processes",
        actionIds: ["stop"],
        hasBackend: true,
        viewId: "v1",
        view: { type: "text", text: { $bind: "summary", fallback: "none" } },
      },
    ];
    const key = guiSurfaceKeyOf("picode-process", "capsule", "session-1");
    const surfaces: Record<string, PluginGuiSurfaceSnapshot> = {
      [key]: {
        loaded: true,
        stateRevision: 1,
        state: { runningCount: 2, summary: "2 active jobs" },
        streams: {},
        streamWatermarks: {},
        pendingInteractions: [],
      },
    };
    const html = render({
      parentSessionId: "session-1",
      variant: "panel",
      contributions,
      surfaces,
    });
    expect(html).toContain("Processes 2");
    expect(html).toContain("2 active jobs");
    // 胶囊分区复用宿主边框/间距，不额外套一层 bg-card 圆角卡片框
    expect(html).not.toContain("border-card-border bg-card");
  });

  it("胶囊插件根节点 when 为 false 时不渲染占位框与空分隔线", () => {
    const contributions: PluginGuiContribution[] = [
      {
        pluginId: "picode-process",
        contributionId: "capsule-section",
        surfaceId: "capsule",
        slot: "session.capsule.section",
        container: "section",
        scope: "session",
        renderer: "native",
        title: "Processes",
        actionIds: [],
        hasBackend: true,
        viewId: "v1",
        view: { type: "text", when: { $bind: "hasRunning" }, text: "hidden" },
      },
    ];
    const key = guiSurfaceKeyOf("picode-process", "capsule", "session-1");
    const hiddenHtml = render({
      parentSessionId: "session-1",
      variant: "panel",
      omitPlan: true,
      contributions,
      surfaces: {
        [key]: {
          loaded: true,
          stateRevision: 1,
          state: { hasRunning: false },
          streams: {},
          streamWatermarks: {},
          pendingInteractions: [],
        },
      },
    });
    expect(hiddenHtml).toBe("");

    const visibleHtml = render({
      parentSessionId: "session-1",
      variant: "panel",
      omitPlan: true,
      contributions,
      surfaces: {
        [key]: {
          loaded: true,
          stateRevision: 2,
          state: { hasRunning: true },
          streams: {},
          streamWatermarks: {},
          pendingInteractions: [],
        },
      },
    });
    expect(visibleHtml).toContain("hidden");

    const miniFallbackHtml = render({
      parentSessionId: "session-1",
      variant: "mini",
      omitPlan: true,
      contributions,
      surfaces: {
        [key]: {
          loaded: true,
          stateRevision: 2,
          state: { hasRunning: true },
          streams: {},
          streamWatermarks: {},
          pendingInteractions: [],
        },
      },
    });
    expect(miniFallbackHtml).toContain("状态");
    expect(miniFallbackHtml).not.toContain("plugin-badges:session.capsule.badge");
  });

  it("草稿态（无会话）不挂载 session 作用域胶囊插件", () => {
    const html = render({ variant: "mini" });
    expect(html).not.toContain("plugin-badges:session.capsule.badge");
  });
});
