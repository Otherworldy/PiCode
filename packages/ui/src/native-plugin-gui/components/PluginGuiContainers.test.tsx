import { Emitter } from "@picode/rpc";
import type { IServiceAccessor, INativePluginGuiService } from "@picode/services";
import type { IPlatformService } from "@picode/shared";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { PlatformProvider } from "@/hooks/usePlatform.js";
import { ServiceProvider } from "@/hooks/useServices.js";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import type { PluginGuiContribution, PluginGuiSurfaceSnapshot } from "../contract.js";
import { guiSurfaceKeyOf } from "../domain/directoryState.js";
import { PluginGuiDirectoryProvider } from "../store/PluginGuiDirectoryStore.js";
import { getSidePaneTabTitle } from "@/app-shell/SidePaneTabTrigger.js";
import { PluginActionItems } from "./PluginActionItems.js";
import { PluginMentionHost } from "./PluginMentionHost.js";
import { PluginPaneHost } from "./PluginPaneHost.js";
import { PluginSectionHost } from "./PluginSectionHost.js";
import { PluginSidePaneLauncherItems } from "./PluginSidePaneLauncherItems.js";

function renderWithStore(input: {
  children: ReactNode;
  contributions?: PluginGuiContribution[];
  surfaces?: Record<string, PluginGuiSurfaceSnapshot>;
  locale?: "en-US" | "zh-CN";
}) {
  const emitter = new Emitter<any>();
  const guiService: INativePluginGuiService = {
    request: vi.fn(async () => ({ status: "contributions" as const, contributions: input.contributions ?? [] })),
    onGuiEvent: () => emitter.event,
  };
  const services = { nativePluginGuiService: guiService } as unknown as IServiceAccessor;
  const platform = {
    resolveNativePluginPageOrigin: async () => "picode-native-page://win-1",
  } as unknown as IPlatformService;

  return renderToStaticMarkup(
    <ZCodeIntlProvider initialLocale={input.locale ?? "en-US"}>
      <ServiceProvider services={services}>
        <PlatformProvider platform={platform}>
          <TooltipProvider>
            <PluginGuiDirectoryProvider
              activeSessionId="sess-1"
              initialContributions={input.contributions}
              initialSurfaces={input.surfaces}
              workspace={{ workspacePath: "/repo", workspaceIdentity: "ws-1" }}
            >
              {input.children}
            </PluginGuiDirectoryProvider>
          </TooltipProvider>
        </PlatformProvider>
      </ServiceProvider>
    </ZCodeIntlProvider>,
  );
}

describe("native-plugin-gui 通用容器契约", () => {
  it("零贡献时所有容器严格静默，不渲染占位按钮、区块或 chips", () => {
    const html = renderWithStore({
      contributions: [],
      children: (
        <>
          <PluginSectionHost sessionId="sess-1" slot="session.capsule.section" />
          <PluginActionItems mode="buttons" sessionId="sess-1" slot="workspace.header.actions" />
          <PluginMentionHost items={[]} onRemove={() => {}} />
          <PluginPaneHost pluginId="none" surfaceId="none" />
        </>
      ),
    });
    expect(html).toBe("");
  });

  it("渲染 native 区块、隔离页面卡片占位、动作徽章与窄屏 Sheet 面板", () => {
    const contributions: PluginGuiContribution[] = [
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
        view: { type: "badge", label: { $bind: "summary", fallback: "0" }, tone: "success" },
      },
      {
        pluginId: "review-ui",
        contributionId: "review-card",
        surfaceId: "review-card",
        slot: "session.tool.renderer",
        container: "section",
        scope: "session",
        renderer: "page",
        title: "Plan Review",
        toolNames: ["exit_plan"],
        pageEntry: "ui/index.html",
        actionIds: [],
        hasBackend: true,
        viewId: "v2",
      },
      {
        pluginId: "picode-process",
        contributionId: "row-badge",
        surfaceId: "capsule",
        slot: "session.row.badge",
        container: "action",
        scope: "session",
        renderer: "native",
        title: "BG",
        badge: "2",
        actionIds: [],
        hasBackend: false,
        viewId: "v1",
      },
      {
        pluginId: "picode-process",
        contributionId: "logs",
        surfaceId: "logs",
        slot: "workspace.bottomPane.tab",
        container: "panel",
        scope: "workspace",
        renderer: "native",
        title: "Process Logs",
        actionIds: [],
        hasBackend: true,
        viewId: "v1",
        view: { type: "log", streamId: "proc-1" },
      },
    ];
    const capsuleKey = guiSurfaceKeyOf("picode-process", "capsule", "sess-1");
    const logsKey = guiSurfaceKeyOf("picode-process", "logs");
    const html = renderWithStore({
      contributions,
      surfaces: {
        [capsuleKey]: {
          loaded: true,
          stateRevision: 1,
          state: { summary: "2 running" },
          streams: {},
          streamWatermarks: {},
          pendingInteractions: [],
        },
        [logsKey]: {
          loaded: true,
          stateRevision: 1,
          state: {},
          streams: { "proc-1": "server listening" },
          streamWatermarks: { "proc-1": "1" },
          pendingInteractions: [],
        },
      },
      children: (
        <>
          <PluginSectionHost sessionId="sess-1" slot="session.capsule.section" />
          <PluginSectionHost sessionId="sess-1" slot="session.tool.renderer" toolName="exit_plan" />
          <PluginActionItems mode="badges" sessionId="sess-1" slot="session.row.badge" />
          <PluginPaneHost pluginId="picode-process" presentation="embedded" surfaceId="logs" />
        </>
      ),
    });

    expect(html).toContain("2 running");
    expect(html).toContain('data-testid="plugin-section:review-ui/review-card"');
    expect(html).toContain("BG 2");
    expect(html).toContain("server listening");
    expect(html).toContain('data-testid="plugin-pane:picode-process/logs"');
    expect(html).not.toMatch(/\btext-(?:xs|sm|base)\b/);

    // ActionItems 拒绝渲染 page 贡献
    const actionWithPageHtml = renderWithStore({
      contributions: [
        {
          pluginId: "bad-page",
          contributionId: "act-page",
          surfaceId: "act-page",
          slot: "workspace.header.actions",
          container: "action",
          scope: "workspace",
          renderer: "page",
          title: "ShouldSkip",
          actionIds: [],
          hasBackend: false,
          viewId: "v1",
        },
      ],
      children: <PluginActionItems mode="buttons" slot="workspace.header.actions" />,
    });
    expect(actionWithPageHtml).toBe("");
  });

  it("支持 Mention 上下文标签渲染且严守 text-ui-* token", () => {
    const html = renderWithStore({
      children: (
        <PluginMentionHost
          items={[{ id: "m1", pluginId: "p1", label: "Process #1", payload: { pid: 1 } }]}
          onRemove={() => {}}
        />
      ),
    });
    expect(html).toContain('data-testid="plugin-mention-chips"');
    expect(html).toContain("Process #1");
    expect(html).not.toMatch(/\btext-(?:xs|sm|base)\b/);
  });

  it("session.composer.toolbar 动态 badge 按钮零计数静默、非零按图标+计数渲染", () => {
    const contributions: PluginGuiContribution[] = [
      {
        pluginId: "picode-process",
        contributionId: "composer-processes",
        surfaceId: "capsule",
        slot: "session.composer.toolbar",
        container: "action",
        scope: "session",
        renderer: "native",
        title: "Processes",
        icon: "terminal",
        badge: { $bind: "badge", fallback: "" },
        targetSurfaceId: "process-logs",
        actionIds: [],
        hasBackend: true,
        viewId: "v1",
      },
    ];
    const key = guiSurfaceKeyOf("picode-process", "capsule", "sess-1");
    const emptyHtml = renderWithStore({
      contributions,
      surfaces: {
        [key]: {
          loaded: true,
          stateRevision: 1,
          state: { runningCount: 0, badge: "" },
          streams: {},
          streamWatermarks: {},
          pendingInteractions: [],
        },
      },
      children: <PluginActionItems mode="buttons" sessionId="sess-1" slot="session.composer.toolbar" />,
    });
    expect(emptyHtml).not.toContain("plugin-action:picode-process/composer-processes");

    const activeHtml = renderWithStore({
      contributions,
      surfaces: {
        [key]: {
          loaded: true,
          stateRevision: 2,
          state: { runningCount: 2, badge: "2" },
          streams: {},
          streamWatermarks: {},
          pendingInteractions: [],
        },
      },
      children: <PluginActionItems mode="buttons" sessionId="sess-1" slot="session.composer.toolbar" />,
    });
    expect(activeHtml).toContain("plugin-action:picode-process/composer-processes");
    expect(activeHtml).toContain("lucide-square-terminal");
    expect(activeHtml).toContain(">2<");
  });

  it("容器标题与 SidePane 标签根据当前界面语言实时解析 titleI18n", () => {
    const contributions: PluginGuiContribution[] = [
      {
        pluginId: "picode-process",
        contributionId: "process-logs",
        surfaceId: "process-logs",
        slot: "workspace.sidePane.tab",
        container: "panel",
        scope: "session",
        renderer: "native",
        title: "Processes",
        titleI18n: { "en-US": "Processes", "zh-CN": "进程" },
        icon: "terminal",
        actionIds: [],
        hasBackend: true,
        viewId: "v1",
      },
      {
        pluginId: "picode-process",
        contributionId: "capsule-badge",
        surfaceId: "capsule",
        slot: "session.capsule.badge",
        container: "action",
        scope: "session",
        renderer: "native",
        title: "Processes",
        titleI18n: { "en-US": "Processes", "zh-CN": "进程" },
        badge: "1",
        targetSurfaceId: "process-logs",
        actionIds: [],
        hasBackend: false,
        viewId: "v1",
      },
    ];
    const zhHtml = renderWithStore({
      locale: "zh-CN",
      contributions,
      children: (
        <>
          <PluginActionItems mode="badges" sessionId="sess-1" slot="session.capsule.badge" />
          <PluginSidePaneLauncherItems mode="launcher" onOpenTab={() => {}} sessionId="sess-1" />
        </>
      ),
    });
    expect(zhHtml).toContain("进程 1");
    expect(zhHtml).toContain(">进程<");

    const tabTitleZh = getSidePaneTabTitle(
      {
        id: "plugin-gui:ws:picode-process:process-logs:session:sess-1",
        type: "plugin-gui",
        pluginId: "picode-process",
        contributionId: "process-logs",
        surfaceId: "process-logs",
        title: "Processes",
        titleI18n: { "en-US": "Processes", "zh-CN": "进程" },
      },
      () => "插件面板",
      "zh-CN",
    );
    expect(tabTitleZh).toBe("进程");
  });
});
