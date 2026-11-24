import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import enUS from "@/i18n/locales/en-US.js";
import {
  closeNativePluginSessionPanelDialog,
  getCurrentNativePluginSessionPanelDialog,
  openNativePluginSessionPanelDialog,
} from "../app/sessionPanelDialogStore.js";
import type { NativePluginPanelRef } from "../contract.js";
import { NativePluginSessionPanelDialog } from "./NativePluginSessionPanelDialog.js";

const panelInputs = vi.hoisted(() => [] as Array<Record<string, unknown>>);
const listInputs = vi.hoisted(() => [] as Array<Record<string, unknown>>);
const listState = vi.hoisted(() => ({ loading: false, unavailable: false, panels: [] as NativePluginPanelRef[] }));

vi.mock("@/components/ui/dialog.js", () => ({
  Dialog: ({ children }: { children: ReactNode }) => <>{children}</>,
  DialogContent: ({ children }: { children: ReactNode }) => <section>{children}</section>,
  DialogDescription: ({ children }: { children: ReactNode }) => <p>{children}</p>,
  DialogHeader: ({ children }: { children: ReactNode }) => <header>{children}</header>,
  DialogTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
}));
vi.mock("../hooks/useNativePluginPanel.js", () => ({
  useNativePluginPanelList: (input: Record<string, unknown>) => {
    listInputs.push(input);
    return listState;
  },
}));
vi.mock("./NativePluginPanelPane.js", () => ({
  NativePluginPanelPane: (props: { tab: Record<string, unknown> }) => {
    panelInputs.push(props.tab);
    return <div data-testid="native-plugin-panel-pane-mock" />;
  },
}));

const target = {
  sessionId: "task-1",
  title: "Nightly build",
  workspacePath: "D:/work/a",
};

function render(): string {
  return renderToStaticMarkup(
    <ZCodeIntlProvider initialLocale="en-US">
      <NativePluginSessionPanelDialog />
    </ZCodeIntlProvider>,
  );
}

beforeEach(() => {
  const current = getCurrentNativePluginSessionPanelDialog();
  if (current) closeNativePluginSessionPanelDialog(current.requestId);
  panelInputs.length = 0;
  listInputs.length = 0;
  listState.loading = false;
  listState.unavailable = false;
  listState.panels = [];
});

describe("任务行会话插件面板对话框", () => {
  it("没有打开请求时不渲染，也不列举", () => {
    expect(render()).toBe("");
    expect(listInputs).toHaveLength(0);
  });

  it("按冻结目标列举，加载中只显示加载态", () => {
    openNativePluginSessionPanelDialog(target);
    listState.loading = true;
    const markup = render();
    expect(listInputs[0]).toMatchObject({
      enabled: true,
      sessionId: "task-1",
      workspacePath: "D:/work/a",
    });
    expect(markup).toContain('data-testid="native-plugin-session-panel-dialog"');
    expect(markup).toContain(enUS["nativePluginPanel.loading"]);
    expect(markup).toContain("Nightly build");
  });

  it("没有贡献时显示空态，不挂载任何面板", () => {
    openNativePluginSessionPanelDialog(target);
    const markup = render();
    expect(markup).toContain('data-testid="native-plugin-session-panel-dialog-empty"');
    expect(markup).toContain(enUS["nativePluginSessionPanel.empty"]);
    expect(panelInputs).toHaveLength(0);
  });

  it("列举完成后等待明确选择，尚未挂载面板", () => {
    openNativePluginSessionPanelDialog(target);
    listState.panels = [
      { contributionId: "overview", pluginId: "sample", title: "Overview" },
      { contributionId: "extra", pluginId: "sample", title: "Extra" },
    ];
    const markup = render();
    expect(markup).toContain('data-testid="native-plugin-session-panel-dialog-list"');
    expect(markup).toContain("Overview");
    expect(markup).toContain("Extra");
    expect(panelInputs).toHaveLength(0);
  });

  it("宿主读取失败时显示独立的不可用状态", () => {
    openNativePluginSessionPanelDialog(target);
    listState.unavailable = true;
    const markup = render();
    expect(markup).toContain(enUS["nativePluginPanel.unavailable"]);
    expect(markup).not.toContain('data-testid="native-plugin-session-panel-dialog-empty"');
  });
});
