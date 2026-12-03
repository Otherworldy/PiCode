import type { IServiceAccessor } from "@picode/services";
import type { GitRepositorySummary } from "@picode/shared";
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

const SAMPLE_GIT_SUMMARY: GitRepositorySummary = {
  workspacePath: "D:/Study/Code/Github/ZCode",
  repoRoot: "D:/Study/Code/Github/ZCode",
  workspaceInRepoPath: ".",
  autoRefreshWatchPaths: [],
  branchName: "main",
  trackingBranchName: null,
  headRefType: "branch",
  ahead: 0,
  behind: 0,
  isDirty: false,
  isGitAvailable: true,
  isRepository: true,
};

function render(input: {
  parentSessionId?: string;
  variant?: "mini" | "panel";
  omitHostContent?: boolean;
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
              gitSummary={input.omitHostContent ? null : SAMPLE_GIT_SUMMARY}
              onRefreshGit={input.omitHostContent ? undefined : vi.fn()}
              parentSessionId={input.parentSessionId}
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
    expect(html).toContain("main");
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
      omitHostContent: true,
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
      omitHostContent: true,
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
      omitHostContent: true,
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

  it("同项目的计划区块按会话读取计划和开合偏好", () => {
    const contribution: PluginGuiContribution = {
      pluginId: "picode-plan",
      contributionId: "plan-progress",
      surfaceId: "plan-progress",
      slot: "session.capsule.section",
      container: "section",
      scope: "session",
      renderer: "native",
      title: "Plan Progress",
      actionIds: [],
      hasBackend: true,
      viewId: "v1",
      view: {
        type: "collapsible",
        defaultOpen: true,
        persistKey: "plan-progress",
        header: { type: "text", text: { $bind: "title" } },
        body: { type: "text", text: { $bind: "steps" } },
      },
    };
    const surfaces: Record<string, PluginGuiSurfaceSnapshot> = {};
    for (const id of ["session-a", "session-b"]) {
      surfaces[guiSurfaceKeyOf(contribution.pluginId, contribution.surfaceId, id)] = {
        loaded: true,
        stateRevision: 1,
        state: { title: `Plan ${id}`, steps: `Steps for ${id}` },
        streams: {},
        streamWatermarks: {},
        pendingInteractions: [],
      };
    }
    const getItem = vi.fn()
      .mockImplementation((key: string) => key.includes('"session-a"') ? "false" : null);
    vi.stubGlobal("localStorage", { getItem });
    try {
      const renderSession = (parentSessionId: string) => render({
        parentSessionId, variant: "panel", contributions: [contribution], surfaces,
      });
      const sessionA = renderSession("session-a");
      expect(sessionA).toContain("Plan session-a");
      expect(sessionA).toContain('data-open="false"');
      expect(sessionA).not.toContain("Plan session-b");
      expect(sessionA).not.toContain("Steps for session-a");
      const sessionB = renderSession("session-b");
      expect(sessionB).toContain("Steps for session-b");
      expect(sessionB).toContain('data-open="true"');
      expect(sessionB).not.toContain("Plan session-a");
      expect(renderSession("session-a")).toContain('data-open="false"');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("草稿态（无会话）不挂载 session 作用域胶囊插件", () => {
    const html = render({ variant: "mini" });
    expect(html).not.toContain("plugin-badges:session.capsule.badge");
  });
});
