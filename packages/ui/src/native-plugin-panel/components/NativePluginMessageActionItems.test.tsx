import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import { NativePluginMessageActionsProvider } from "./NativePluginMessageActionsProvider.js";
import { NativePluginMessageActionItems } from "./NativePluginMessageActionItems.js";
import { NativePluginSessionSlotBody } from "./NativePluginSessionSlotItems.js";

/**
 * 会话消息操作栏的挂载边界
 * （见 docs/specs/picode-native-plugin-session-message-actions.md）。
 *
 * 列举是会话级的一次读取（provider），消息行只消费投影结果；没有服务上下文、没有会话、
 * 没有稳定消息身份或目录未宣告时都不挂载、不列举。打开时把手势冻结的 `messageId`
 * 带进快照读取。
 */
const listInputs = vi.hoisted(() => [] as Array<Record<string, unknown>>);
const snapshotInputs = vi.hoisted(() => [] as Array<Record<string, unknown>>);
const mountSlotEnabled = vi.hoisted(() => ({ value: false }));
const servicesAvailable = vi.hoisted(() => ({ value: false }));

const PANELS = [
  { contributionId: "panel", pluginId: "sample", slot: "session.panel", title: "Side panel" },
  { contributionId: "header", pluginId: "sample", slot: "session.header", title: "Header" },
  {
    contributionId: "annotate",
    pluginId: "sample",
    slot: "session.message.actions",
    title: "Annotate",
  },
  {
    contributionId: "zeta",
    pluginId: "aaa.plugin",
    slot: "session.message.actions",
    title: "Summarize",
  },
];

vi.mock("@/hooks/useServices.js", () => ({
  useOptionalServices: () => (servicesAvailable.value ? {} : undefined),
}));
vi.mock("@picode/plugin-sdk", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@picode/plugin-sdk")>();
  return {
    ...actual,
    getPluginUiSlot: (id: string) => {
      const slot = actual.getPluginUiSlot(id);
      // 生产目录里这个消息操作栏仍是 `supported: false`；测试替身只翻转这一处装配位。
      const mount = id === "session.message.actions";
      return slot && mount ? { ...slot, supported: mountSlotEnabled.value } : slot;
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
      loading: false,
      snapshot: null,
      status: "unavailable",
    };
  },
}));
vi.mock("./NativePluginPanelContent.js", () => ({
  NativePluginPanelContent: () => null,
}));

const session = { sessionId: "session-1", workspacePath: "D:/work/a" };
const message = { ...session, messageId: "entry-1" };

/** 消息行 + 会话级 provider：真实挂载形状。 */
function renderMounted(
  props: {
    messageId?: string | null;
    sessionId?: string | null;
    workspacePath?: string;
  } = {},
  options: { provider?: boolean } = {},
): string {
  const items = <NativePluginMessageActionItems {...message} {...props} />;
  // 草稿态要真的传 null：用 `??` 回落会把 null 当成"没给"。
  const providerSessionId = "sessionId" in props ? (props.sessionId ?? null) : session.sessionId;
  return render(
    options.provider === false ? (
      items
    ) : (
      <NativePluginMessageActionsProvider {...session} sessionId={providerSessionId}>
        {items}
      </NativePluginMessageActionsProvider>
    ),
  );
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

function withMountEnabled(run: () => void): void {
  mountSlotEnabled.value = true;
  try {
    run();
  } finally {
    mountSlotEnabled.value = false;
  }
}

function expectEmptyMount(markup: string): void {
  expect(markup).not.toContain("data-session-slot=");
  expect(markup).not.toContain("data-session-slot-entry=");
  expect(markup).not.toContain('data-testid="native-plugin-message-actions"');
}

describe("原生插件消息操作栏挂载点", () => {
  it("没有消息身份时不挂载", () => {
    withServices(() => {
      withMountEnabled(() => {
        expectEmptyMount(renderMounted({ messageId: null }));
        expectEmptyMount(renderMounted({ messageId: undefined }));
        expectEmptyMount(renderMounted({ messageId: "" }));
      });
    });
  });

  it("草稿态与没有宿主服务上下文都不挂载，也不列举", () => {
    listInputs.length = 0;
    withMountEnabled(() => {
      expectEmptyMount(renderMounted({ sessionId: null }));
    });
    withServices(() => {
      withMountEnabled(() => {
        expectEmptyMount(renderMounted({ sessionId: null }));
      });
    });
    expect(listInputs).toEqual([]);
  });

  it("目录未宣告装配时即使有服务上下文也不列举", () => {
    listInputs.length = 0;
    withServices(() => {
      expectEmptyMount(renderMounted());
    });
    expect(listInputs).toEqual([]);
  });

  it("没有会话级 provider 时消息行不渲染入口", () => {
    listInputs.length = 0;
    withServices(() => {
      withMountEnabled(() => {
        expectEmptyMount(renderMounted({}, { provider: false }));
      });
    });
    expect(listInputs).toEqual([]);
  });

  it("会话边界只列举一次，消息行按插件与贡献排序复用投影", () => {
    listInputs.length = 0;
    withServices(() => {
      withMountEnabled(() => {
        const markup = render(
          <NativePluginMessageActionsProvider {...session}>
            <div>
              <NativePluginMessageActionItems {...message} />
              <NativePluginMessageActionItems {...message} messageId="entry-2" />
            </div>
          </NativePluginMessageActionsProvider>,
        );
        expect(markup).toContain('data-session-slot="session.message.actions"');
        expect(markup).toContain(">Annotate<");
        expect(markup).toContain(">Summarize<");
        // 侧栏与页头贡献不会被错挂进消息操作栏。
        expect(markup).not.toContain(">Side panel<");
        expect(markup).not.toContain(">Header<");
        // 稳定排序：插件 ID 优先。
        expect(markup.indexOf(">Summarize<")).toBeLessThan(markup.indexOf(">Annotate<"));
      });
    });
    // 两条消息行共用同一次会话级列举。
    expect(listInputs).toHaveLength(1);
    expect(listInputs[0]).toMatchObject({
      enabled: true,
      sessionId: "session-1",
      slot: "session.message.actions",
      workspacePath: "D:/work/a",
    });
  });

  it("打开时按冻结的消息身份与同一扩展点读取一次快照", () => {
    snapshotInputs.length = 0;
    withServices(() => {
      const markup = render(
        <NativePluginSessionSlotBody
          entry={{
            contributionId: "annotate",
            pluginId: "sample",
            slot: "session.message.actions",
            title: "Annotate",
          }}
          messageId="entry-frozen"
          remoteSessionId={undefined}
          sessionId="session-1"
          slot="session.message.actions"
          workspaceIdentity="local-identity"
          workspacePath="D:/work/a"
        />,
      );
      expect(markup).toContain('data-testid="native-plugin-session-slot-body"');
      expect(markup).toContain("native-plugin-session-slot:sample/annotate");
    });
    expect(snapshotInputs).toHaveLength(1);
    expect(snapshotInputs[0]).toMatchObject({
      contributionId: "annotate",
      enabled: true,
      messageId: "entry-frozen",
      pluginId: "sample",
      sessionId: "session-1",
      slot: "session.message.actions",
      workspaceIdentity: "local-identity",
      workspacePath: "D:/work/a",
    });
  });
});
