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
import {
  PluginActionItems,
  PluginAppSidebarNavItems,
  PluginGuiDirectoryProvider,
  PluginPaneHost,
  PluginSectionHost,
  PluginSidePaneLauncherItems,
  type PluginGuiContribution,
  type PluginGuiSurfaceSnapshot,
} from "@/native-plugin-gui/index.js";
import { guiSurfaceKeyOf } from "@/native-plugin-gui/domain/directoryState.js";
import { WorkspaceHeaderActionSection } from "@/WorkspaceHeaderSections/WorkspaceHeaderActionSection.js";

function renderWithPlugins(input: {
  children: ReactNode;
  contributions?: PluginGuiContribution[];
  surfaces?: Record<string, PluginGuiSurfaceSnapshot>;
  sessionId?: string;
}) {
  const emitter = new Emitter<any>();
  const guiService: INativePluginGuiService = {
    request: vi.fn(async () => ({
      status: "contributions" as const,
      contributions: input.contributions ?? [],
    })),
    onGuiEvent: () => emitter.event,
  };
  const services = { nativePluginGuiService: guiService } as unknown as IServiceAccessor;
  const platform = {
    resolveNativePluginPageOrigin: async () => "picode-native-page://win-1",
    getPlatform: () => "win32",
  } as unknown as IPlatformService;

  return renderToStaticMarkup(
    <ZCodeIntlProvider initialLocale="en-US">
      <ServiceProvider services={services}>
        <PlatformProvider platform={platform}>
          <TooltipProvider>
            <PluginGuiDirectoryProvider
              activeSessionId={input.sessionId ?? "sess-1"}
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

describe("22 挂载点集成验收（零贡献静默 + 全容器挂载）", () => {
  it("零插件时顶栏、侧栏导航、加号菜单与工具栏均无空插件入口", () => {
    const html = renderWithPlugins({
      contributions: [],
      children: (
        <>
          <WorkspaceHeaderActionSection
            activeTaskId="sess-1"
            isSidePaneOpen
            isTerminalOpen={false}
            onSelectBranchGraphTask={() => {}}
            onToggleSidePane={() => {}}
            onToggleTerminal={() => {}}
            simplifyForNarrowRemote
            workspaceAbsPath="/repo"
            workspaceIdentity="ws-1"
          />
          <PluginAppSidebarNavItems activeMainView={null} onSelectMainView={() => {}} />
          <PluginSidePaneLauncherItems mode="launcher" onOpenTab={() => {}} />
          <PluginSectionHost sessionId="sess-1" slot="session.header" />
          <PluginSectionHost sessionId="sess-1" slot="session.inline" />
          <PluginSectionHost sessionId="sess-1" slot="session.interaction" />
          <PluginSectionHost sessionId="sess-1" slot="session.composer.above" />
          <PluginActionItems mode="buttons" sessionId="sess-1" slot="session.composer.toolbar" />
          <PluginActionItems mode="buttons" sessionId="sess-1" slot="session.composer.footer" />
        </>
      ),
    });

    expect(html).not.toContain("native-plugin-page-launcher");
    expect(html).not.toContain("plugin-action:");
    expect(html).not.toContain("sidebar-plugin-nav:");
    expect(html).not.toContain("plugin-section-host:");
    expect(html).not.toContain("data-side-pane-open-tab-item");
  });

  it("自定义工具卡渲染、划词附加动作、主视图入口与右侧栏启动器按需渲染", () => {
    const toolKey = guiSurfaceKeyOf("picode-process", "proc-card", "sess-1");
    const contributions: PluginGuiContribution[] = [
      {
        pluginId: "demo-nav",
        contributionId: "nav",
        surfaceId: "nav",
        slot: "app.sidebar.nav",
        container: "action",
        scope: "app",
        renderer: "native",
        title: "Process Monitor",
        targetSurfaceId: "main-board",
        actionIds: [],
        hasBackend: false,
      },
      {
        pluginId: "demo-nav",
        contributionId: "main-board",
        surfaceId: "main-board",
        slot: "app.mainView",
        container: "panel",
        scope: "app",
        renderer: "native",
        title: "Monitor Board",
        actionIds: [],
        hasBackend: true,
        view: { type: "text", text: "Live Monitor" },
      },
      {
        pluginId: "demo-nav",
        contributionId: "side-tab",
        surfaceId: "side-tab",
        slot: "workspace.sidePane.tab",
        container: "panel",
        scope: "workspace",
        renderer: "page",
        title: "Trace Tab",
        pageEntry: "ui/trace.html",
        actionIds: [],
        hasBackend: true,
      },
      {
        pluginId: "picode-process",
        contributionId: "proc-card",
        surfaceId: "proc-card",
        slot: "session.tool.renderer",
        container: "section",
        scope: "session",
        renderer: "native",
        title: "Background Process",
        toolNames: ["process_start"],
        actionIds: ["stop"],
        hasBackend: true,
        view: { type: "text", text: { $bind: "command", fallback: "running" } },
      },
      {
        pluginId: "demo-nav",
        contributionId: "sel-act",
        surfaceId: "sel-act",
        slot: "session.selection.actions",
        container: "action",
        scope: "session",
        renderer: "native",
        title: "Explain Selection",
        actionIds: ["explain"],
        hasBackend: true,
      },
    ];
    const html = renderWithPlugins({
      contributions,
      surfaces: {
        [toolKey]: {
          loaded: true,
          stateRevision: 1,
          state: { command: "pnpm dev" },
          streams: {},
          streamWatermarks: {},
          pendingInteractions: [],
        },
      },
      children: (
        <>
          <PluginAppSidebarNavItems activeMainView={null} onSelectMainView={() => {}} />
          <PluginPaneHost pluginId="demo-nav" surfaceId="main-board" />
          <PluginSidePaneLauncherItems mode="launcher" onOpenTab={() => {}} />
          <PluginSectionHost
            frozenContext={{ toolCallId: "tc-1" }}
            sessionId="sess-1"
            slot="session.tool.renderer"
            toolName="process_start"
          />
          <PluginActionItems
            frozenContext={{ selectedText: "const x = 1;" }}
            mode="selectionMenuButtons"
            sessionId="sess-1"
            slot="session.selection.actions"
          />
        </>
      ),
    });

    expect(html).toContain('data-testid="sidebar-plugin-nav:demo-nav/nav"');
    expect(html).toContain("Live Monitor");
    expect(html).toContain('data-side-pane-open-tab-item="plugin-gui:demo-nav/side-tab"');
    expect(html).toContain("pnpm dev");
    expect(html).toContain("Explain Selection");
    expect(html).not.toMatch(/\btext-(?:xs|sm|base)\b/);
  });

  it("窄屏 Sheet 抽屉与隔离 page 容器分支按契约渲染", () => {
    const contributions: PluginGuiContribution[] = [
      {
        pluginId: "page-pkg",
        contributionId: "side-page",
        surfaceId: "side-page",
        slot: "workspace.sidePane.tab",
        container: "panel",
        scope: "workspace",
        renderer: "page",
        title: "Mobile Page Drawer",
        pageEntry: "ui/index.html",
        actionIds: [],
        hasBackend: true,
      },
    ];
    const sheetHtml = renderWithPlugins({
      contributions,
      children: (
        <PluginPaneHost
          onClose={() => {}}
          pluginId="page-pkg"
          presentation="sheet"
          surfaceId="side-page"
        />
      ),
    });
    expect(sheetHtml).not.toMatch(/\btext-(?:xs|sm|base)\b/);
  });
});
