import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import { NativePluginSessionSlotBody } from "./NativePluginSessionSlotItems.js";
import {
  NativePluginComposerToolbarItems,
  NativePluginSessionHeaderItems,
} from "./NativePluginSessionSlotItems.js";

/**
 * 页头与输入工具栏两处挂载点的边界
 * （见 docs/specs/picode-native-plugin-session-header-composer.md）。
 * 草稿态、无服务上下文与目录未宣告都不挂载、不列举；已挂载时各写自己的扩展点，
 * 展开只按该扩展点与贡献 ID 读一次快照。
 */
const listInputs = vi.hoisted(() => [] as Array<Record<string, unknown>>);
const snapshotInputs = vi.hoisted(() => [] as Array<Record<string, unknown>>);
const mountSlotsEnabled = vi.hoisted(() => ({ value: false }));
const servicesAvailable = vi.hoisted(() => ({ value: false }));
const snapshotCurrent = vi.hoisted(() => ({ value: true }));

const PANELS = [
  { contributionId: "panel", pluginId: "sample", slot: "session.panel", title: "Side panel" },
  { contributionId: "header", pluginId: "sample", slot: "session.header", title: "Header" },
  {
    contributionId: "toolbar",
    pluginId: "sample",
    slot: "session.composer.toolbar",
    title: "Toolbar",
  },
];

const toolbarSnapshot = { panel: PANELS[2] };

vi.mock("@/hooks/useServices.js", () => ({
  useOptionalServices: () => (servicesAvailable.value ? {} : undefined),
}));
vi.mock("@picode/plugin-sdk", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@picode/plugin-sdk")>();
  return {
    ...actual,
    getPluginUiSlot: (id: string) => {
      const slot = actual.getPluginUiSlot(id);
      const mount = id === "session.header" || id === "session.composer.toolbar";
      return slot && mount ? { ...slot, supported: mountSlotsEnabled.value } : slot;
    },
  };
});
vi.mock("../hooks/useNativePluginPanel.js", () => ({
  useNativePluginPanelList: (input: Record<string, unknown>) => {
    listInputs.push(input);
    return { loading: false, panels: PANELS };
  },
  useNativePluginPanelSnapshot: (input: Record<string, unknown>) => {
    snapshotInputs.push(input);
    return {
      invoke: () => Promise.resolve({ code: "plugin_capability_unavailable", status: "rejected" }),
      addComposerContext: async (snapshot: unknown, _action: unknown, add: () => boolean) =>
        snapshotCurrent.value && snapshot === toolbarSnapshot && add(),
      loading: false,
      snapshot: toolbarSnapshot,
      status: "ready",
    };
  },
}));
const contentProps = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock("./NativePluginPanelContent.js", () => ({
  NativePluginPanelContent: (props: Record<string, unknown>) => {
    contentProps.push(props);
    return null;
  },
}));

interface MountProps {
  remoteSessionId?: string;
  sessionId: string | null;
  workspaceIdentity?: string;
  workspacePath: string;
}

function render(node: React.ReactNode): string {
  return renderToStaticMarkup(<ZCodeIntlProvider initialLocale="en-US">{node}</ZCodeIntlProvider>);
}

function withServices(run: () => void): void {
  servicesAvailable.value = true;
  try {
    run();
  } finally {
    servicesAvailable.value = false;
  }
}

function withMountsEnabled(run: () => void): void {
  mountSlotsEnabled.value = true;
  try {
    run();
  } finally {
    mountSlotsEnabled.value = false;
  }
}

const target: MountProps = { sessionId: "session-1", workspacePath: "D:/work/a" };

/** 未挂载时入口组为空（锚点仍在，靠 `empty:hidden` 不占布局），也不产生任何入口。 */
function expectEmptyMount(markup: string): void {
  expect(markup).not.toContain("data-session-slot=");
  expect(markup).not.toContain("data-session-slot-entry=");
}

describe("原生插件页头与工具条挂载点", () => {
  it("草稿态（无会话）两处都不挂载，也不列举", () => {
    listInputs.length = 0;
    withServices(() => {
      withMountsEnabled(() => {
        expectEmptyMount(render(<NativePluginSessionHeaderItems {...target} sessionId={null} />));
        expectEmptyMount(render(<NativePluginComposerToolbarItems {...target} sessionId={null} />));
      });
    });
    expect(listInputs).toEqual([]);
  });

  it("没有宿主服务上下文时不挂载，也不列举", () => {
    listInputs.length = 0;
    withMountsEnabled(() => {
      expectEmptyMount(render(<NativePluginSessionHeaderItems {...target} />));
      expectEmptyMount(render(<NativePluginComposerToolbarItems {...target} />));
    });
    expect(listInputs).toEqual([]);
  });

  it("目录未宣告装配时即使有服务上下文也不列举", () => {
    listInputs.length = 0;
    withServices(() => {
      expectEmptyMount(render(<NativePluginSessionHeaderItems {...target} />));
      expectEmptyMount(render(<NativePluginComposerToolbarItems {...target} />));
    });
    expect(listInputs).toEqual([]);
  });

  it("页头与工具条各自只列举自己的扩展点，且不投影侧栏面板", () => {
    listInputs.length = 0;
    withServices(() => {
      withMountsEnabled(() => {
        const header = render(<NativePluginSessionHeaderItems {...target} />);
        expect(header).toContain('data-testid="native-plugin-session-header"');
        expect(header).toContain('data-session-slot="session.header"');
        expect(header).toContain(">Header<");
        expect(header).not.toContain(">Toolbar<");
        expect(header).not.toContain(">Side panel<");

        const toolbar = render(<NativePluginComposerToolbarItems {...target} />);
        expect(toolbar).toContain('data-testid="native-plugin-composer-toolbar"');
        expect(toolbar).toContain('data-session-slot="session.composer.toolbar"');
        expect(toolbar).toContain(">Toolbar<");
        expect(toolbar).not.toContain(">Header<");
      });
    });
    expect(listInputs).toHaveLength(2);
    expect(listInputs[0]).toMatchObject({
      enabled: true,
      sessionId: "session-1",
      slot: "session.header",
      workspacePath: "D:/work/a",
    });
    expect(listInputs[1]).toMatchObject({
      enabled: true,
      sessionId: "session-1",
      slot: "session.composer.toolbar",
      workspacePath: "D:/work/a",
    });
  });

  it("输入工具栏的正文才有本地追加端口，页头不注入", async () => {
    const onAddComposerContext = vi.fn(() => true);
    contentProps.length = 0;
    let add: ((request: { actionId: string; contributionId: string; pluginId: string; text: string }) => Promise<boolean>) | undefined;
    withServices(() => {
      withMountsEnabled(() => {
        render(
          <NativePluginSessionSlotBody
            entry={{ contributionId: "toolbar", pluginId: "sample", slot: "session.composer.toolbar", title: "Toolbar" }}
            onAddComposerContext={onAddComposerContext}
            sessionId="session-1"
            slot="session.composer.toolbar"
            workspacePath="D:/work/a"
          />,
        );
        add = contentProps.at(-1)?.onAddComposerContext as typeof add;
        expect(add).toBeTypeOf("function");

        render(
          <NativePluginSessionSlotBody
            entry={{ contributionId: "header", pluginId: "sample", slot: "session.header", title: "Header" }}
            onAddComposerContext={onAddComposerContext}
            sessionId="session-1"
            slot="session.header"
            workspacePath="D:/work/a"
          />,
        );
        expect(contentProps.at(-1)?.onAddComposerContext).toBeUndefined();
      });
    });
    const request = { actionId: "add", contributionId: "toolbar", pluginId: "sample", text: "Rules" };
    await expect(add?.(request)).resolves.toBe(true);
    snapshotCurrent.value = false;
    try {
      await expect(add?.(request)).resolves.toBe(false);
      expect(onAddComposerContext).toHaveBeenCalledExactlyOnceWith(request);
    } finally {
      snapshotCurrent.value = true;
    }
  });

  it("展开时按同一扩展点与贡献 ID 读取一次快照", () => {
    snapshotInputs.length = 0;
    withServices(() => {
      withMountsEnabled(() => {
        const markup = render(
          <NativePluginSessionSlotBody
            entry={{
              contributionId: "header",
              pluginId: "sample",
              slot: "session.header",
              title: "Header",
            }}
            remoteSessionId={undefined}
            sessionId="session-1"
            slot="session.header"
            workspaceIdentity="local-identity"
            workspacePath="D:/work/a"
          />,
        );
        expect(markup).toContain('data-testid="native-plugin-session-slot-body"');
        expect(markup).toContain("native-plugin-session-slot:sample/header");
      });
    });
    expect(snapshotInputs).toHaveLength(1);
    expect(snapshotInputs[0]).toMatchObject({
      contributionId: "header",
      enabled: true,
      pluginId: "sample",
      sessionId: "session-1",
      slot: "session.header",
      workspaceIdentity: "local-identity",
      workspacePath: "D:/work/a",
    });
  });
});
