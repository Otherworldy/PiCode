import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ToolCallRow } from "@picode/shared/picode-protocol-v4";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import { DEFAULT_CODE_PREVIEW_SETTINGS } from "@/lib/codePreviewSettings.js";
import { ConversationRowView } from "@/v4/ConversationRowView.js";
import { NativePluginSessionSlotBody } from "./NativePluginSessionSlotItems.js";
import { NativePluginToolDetailItems } from "./NativePluginToolDetailItems.js";
import { NativePluginToolDetailProvider } from "./NativePluginToolDetailProvider.js";

/**
 * 工具附页的挂载与目标冻结边界
 * （见 docs/specs/picode-native-plugin-session-tool-detail.md）。
 *
 * 列举是会话级的一次读取（provider），工具行只消费投影结果；没有服务上下文、没有会话、
 * 缺少消息或工具调用身份、或目录未宣告时都不挂载、不列举。打开时把**手势那一刻**冻结的
 * `messageId` 与 `toolCallId` 一起带进快照读取。
 */
const listInputs = vi.hoisted(() => [] as Array<Record<string, unknown>>);
const snapshotInputs = vi.hoisted(() => [] as Array<Record<string, unknown>>);
const mountSlotEnabled = vi.hoisted(() => ({ value: false }));
const servicesAvailable = vi.hoisted(() => ({ value: false }));

const PANELS = [
  { contributionId: "panel", pluginId: "sample", slot: "session.panel", title: "Side panel" },
  {
    contributionId: "actions",
    pluginId: "sample",
    slot: "session.message.actions",
    title: "Notes",
  },
  {
    contributionId: "inspect",
    pluginId: "sample",
    slot: "session.tool.detail",
    title: "Inspect",
  },
  {
    contributionId: "zeta",
    pluginId: "aaa.plugin",
    slot: "session.tool.detail",
    title: "Chart",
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
      // 生产目录里工具附页仍是 `supported: false`；测试替身只翻转这一处装配位。
      const mount = id === "session.tool.detail";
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
const tool = { ...session, messageId: "entry-1", toolCallId: "tool-1" };

function render(node: React.ReactNode): string {
  return renderToStaticMarkup(<ZCodeIntlProvider initialLocale="en-US">{node}</ZCodeIntlProvider>);
}

function renderMounted(
  props: {
    messageId?: string | null;
    sessionId?: string | null;
    toolCallId?: string | null;
  } = {},
  options: { provider?: boolean } = {},
): string {
  const items = <NativePluginToolDetailItems {...tool} {...props} />;
  const providerSessionId = "sessionId" in props ? (props.sessionId ?? null) : session.sessionId;
  return render(
    options.provider === false ? (
      items
    ) : (
      <NativePluginToolDetailProvider {...session} sessionId={providerSessionId}>
        {items}
      </NativePluginToolDetailProvider>
    ),
  );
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
  expect(markup).not.toContain('data-testid="native-plugin-tool-detail"');
}

describe("原生插件工具附页挂载点", () => {
  it("缺少消息或工具调用身份时不挂载", () => {
    withServices(() => {
      withMountEnabled(() => {
        expectEmptyMount(renderMounted({ messageId: null }));
        expectEmptyMount(renderMounted({ messageId: undefined }));
        expectEmptyMount(renderMounted({ messageId: "" }));
        expectEmptyMount(renderMounted({ toolCallId: null }));
        expectEmptyMount(renderMounted({ toolCallId: undefined }));
        expectEmptyMount(renderMounted({ toolCallId: "" }));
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

  it("没有会话级 provider 时工具行不渲染入口", () => {
    listInputs.length = 0;
    withServices(() => {
      withMountEnabled(() => {
        expectEmptyMount(renderMounted({}, { provider: false }));
      });
    });
    expect(listInputs).toEqual([]);
  });

  it("会话边界只列举一次，工具行按插件与贡献排序复用投影", () => {
    listInputs.length = 0;
    withServices(() => {
      withMountEnabled(() => {
        const markup = render(
          <NativePluginToolDetailProvider {...session}>
            <div>
              <NativePluginToolDetailItems {...tool} />
              <NativePluginToolDetailItems {...tool} toolCallId="tool-2" />
            </div>
          </NativePluginToolDetailProvider>,
        );
        expect(markup).toContain('data-session-slot="session.tool.detail"');
        expect(markup).toContain('title="Inspect"');
        expect(markup).toContain('title="Chart"');
        // 侧栏与消息操作贡献不会被错挂进工具附页。
        expect(markup).not.toContain(">Side panel<");
        expect(markup).not.toContain(">Notes<");
        // 图标入口不渲染标题正文；标题只作为无障碍名与提示。
        expect(markup).not.toContain(">Inspect<");
      });
    });
    // 两条工具行共用同一次会话级列举。
    expect(listInputs).toHaveLength(1);
    expect(listInputs[0]).toMatchObject({
      enabled: true,
      sessionId: "session-1",
      slot: "session.tool.detail",
      workspacePath: "D:/work/a",
    });
  });

  it("共享工具行只在有转录归属时显示入口", () => {
    const row: ToolCallRow = {
      rowId: 1,
      turnId: "turn:1",
      createdAt: 0,
      createdAtSeq: 1,
      kind: "toolCall",
      toolCallId: "tool-1",
      toolName: "Read",
      status: "running",
      inputText: '{"path":"README.md"}',
      assistantResponseId: "response:turn:1:2",
    };
    const renderRow = (toolRow: ToolCallRow) =>
      render(
        <TooltipProvider>
          <NativePluginToolDetailProvider {...session}>
            <ConversationRowView
              row={toolRow}
              context={{ ...session, theme: "dark", codePreviewSettings: DEFAULT_CODE_PREVIEW_SETTINGS }}
            />
          </NativePluginToolDetailProvider>
        </TooltipProvider>,
      );
    withServices(() => {
      withMountEnabled(() => {
        expectEmptyMount(renderRow(row));
        expectEmptyMount(renderRow({ ...row, assistantResponseId: "legacy-entry" }));
        expect(renderRow({ ...row, assistantTranscriptMessageId: "entry-1" })).toContain('title="Inspect"');
      });
    });
  });

  it("打开时按冻结的消息与工具调用身份读取一次快照", () => {
    snapshotInputs.length = 0;
    withServices(() => {
      const markup = render(
        <NativePluginSessionSlotBody
          entry={{
            contributionId: "inspect",
            pluginId: "sample",
            slot: "session.tool.detail",
            title: "Inspect",
          }}
          messageId="entry-frozen"
          remoteSessionId={undefined}
          sessionId="session-1"
          slot="session.tool.detail"
          toolCallId="tool-frozen"
          workspaceIdentity="local-identity"
          workspacePath="D:/work/a"
        />,
      );
      expect(markup).toContain('data-testid="native-plugin-session-slot-body"');
      expect(markup).toContain("native-plugin-session-slot:sample/inspect");
    });
    expect(snapshotInputs).toHaveLength(1);
    expect(snapshotInputs[0]).toMatchObject({
      contributionId: "inspect",
      enabled: true,
      messageId: "entry-frozen",
      pluginId: "sample",
      sessionId: "session-1",
      slot: "session.tool.detail",
      toolCallId: "tool-frozen",
      workspaceIdentity: "local-identity",
      workspacePath: "D:/work/a",
    });
  });
});
