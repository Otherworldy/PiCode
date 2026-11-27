import { Emitter } from "@picode/rpc";
import type { IServiceAccessor, INativePluginGuiService } from "@picode/services";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ServiceProvider } from "@/hooks/useServices.js";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import type { PluginGuiContribution, PluginGuiOpenSurfaceRequest } from "../contract.js";
import { PluginGuiDirectoryProvider } from "../store/PluginGuiDirectoryStore.js";

const capturedDropdownSelects: Array<(event: Event) => void> = [];
const capturedContextSelects: Array<(event: Event) => void> = [];

vi.mock("@/components/ui/dropdown-menu.js", () => ({
  DropdownMenuItem: ({
    children,
    onSelect,
  }: {
    children?: ReactNode;
    onSelect?: (event: Event) => void;
  }) => {
    if (onSelect) capturedDropdownSelects.push(onSelect);
    return <button type="button">{children}</button>;
  },
}));

vi.mock("@/components/ui/context-menu.js", () => ({
  ContextMenuItem: ({
    children,
    onSelect,
  }: {
    children?: ReactNode;
    onSelect?: (event: Event) => void;
  }) => {
    if (onSelect) capturedContextSelects.push(onSelect);
    return <button type="button">{children}</button>;
  },
}));

import { PluginActionItems } from "./PluginActionItems.js";

const MEMORY_MENU_ENTRY: PluginGuiContribution = {
  pluginId: "picode-memory@picode-plugins-official",
  contributionId: "memory-workspace-menu",
  surfaceId: "memory-workspace-menu",
  targetSurfaceId: "memory-pane",
  slot: "workspace.menu",
  container: "action",
  scope: "workspace",
  renderer: "native",
  title: "Project Memory",
  titleI18n: { "en-US": "Project Memory", "zh-CN": "项目记忆" },
  icon: "logs",
  actionIds: [],
  hasBackend: true,
};

const MEMORY_PANE_ENTRY: PluginGuiContribution = {
  pluginId: "picode-memory@picode-plugins-official",
  contributionId: "memory-pane",
  surfaceId: "memory-pane",
  slot: "workspace.sidePane.tab",
  container: "panel",
  scope: "workspace",
  renderer: "page",
  title: "Memory",
  titleI18n: { "en-US": "Memory", "zh-CN": "记忆" },
  icon: "logs",
  pageEntry: "ui/index.html",
  actionIds: [],
  hasBackend: true,
};

function createServices(): IServiceAccessor {
  const emitter = new Emitter<never>();
  const guiService: INativePluginGuiService = {
    request: vi.fn(async () => ({
      status: "contributions" as const,
      contributions: [MEMORY_MENU_ENTRY, MEMORY_PANE_ENTRY],
    })),
    onGuiEvent: () => emitter.event,
  };
  return { nativePluginGuiService: guiService } as unknown as IServiceAccessor;
}

describe("PluginActionItems Radix synthetic CustomEvent handling", () => {
  beforeEach(() => {
    capturedDropdownSelects.length = 0;
    capturedContextSelects.length = 0;
  });

  it("opens target plugin surface from dropdownItems even when Radix passes a synthetic Event with isTrusted=false", () => {
    const opened: PluginGuiOpenSurfaceRequest[] = [];
    const onAfterTrigger = vi.fn();
    const html = renderToStaticMarkup(
      <ZCodeIntlProvider initialLocale="zh-CN">
        <ServiceProvider services={createServices()}>
          <PluginGuiDirectoryProvider
            initialContributions={[MEMORY_MENU_ENTRY, MEMORY_PANE_ENTRY]}
            onOpenSurface={(req) => opened.push(req)}
            workspace={{ workspacePath: "/repo" }}
          >
            <PluginActionItems
              mode="dropdownItems"
              onAfterTrigger={onAfterTrigger}
              slot="workspace.menu"
            />
          </PluginGuiDirectoryProvider>
        </ServiceProvider>
      </ZCodeIntlProvider>,
    );

    expect(html).toContain("项目记忆");
    expect(capturedDropdownSelects).toHaveLength(1);
    // 复现 Radix UI DropdownMenuItem.onSelect 派发的合成 CustomEvent（isTrusted 恒为 false）。
    capturedDropdownSelects[0]!({ isTrusted: false } as unknown as Event);

    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatchObject({
      pluginId: "picode-memory@picode-plugins-official",
      surfaceId: "memory-pane",
      slot: "workspace.sidePane.tab",
    });
    expect(onAfterTrigger).toHaveBeenCalledOnce();
  });

  it("opens target plugin surface from contextItems when Radix passes a synthetic Event with isTrusted=false", () => {
    const opened: PluginGuiOpenSurfaceRequest[] = [];
    const onAfterTrigger = vi.fn();
    renderToStaticMarkup(
      <ZCodeIntlProvider initialLocale="zh-CN">
        <ServiceProvider services={createServices()}>
          <PluginGuiDirectoryProvider
            initialContributions={[MEMORY_MENU_ENTRY, MEMORY_PANE_ENTRY]}
            onOpenSurface={(req) => opened.push(req)}
            workspace={{ workspacePath: "/repo" }}
          >
            <PluginActionItems
              mode="contextItems"
              onAfterTrigger={onAfterTrigger}
              slot="workspace.menu"
            />
          </PluginGuiDirectoryProvider>
        </ServiceProvider>
      </ZCodeIntlProvider>,
    );

    expect(capturedContextSelects).toHaveLength(1);
    capturedContextSelects[0]!({ isTrusted: false } as unknown as Event);

    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatchObject({
      pluginId: "picode-memory@picode-plugins-official",
      surfaceId: "memory-pane",
      slot: "workspace.sidePane.tab",
    });
    expect(onAfterTrigger).toHaveBeenCalledOnce();
  });
});
