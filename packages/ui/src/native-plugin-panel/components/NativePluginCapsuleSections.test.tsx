import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import { NATIVE_PLUGIN_CAPSULE_SECTION_LIMIT } from "../contract.js";
import { NativePluginCapsuleSections } from "./NativePluginCapsuleSections.js";

/**
 * 胶囊展开后自动显示的独立区块（见 docs/specs/picode-native-plugin-session-capsule.md）：
 * 目录宣告可用且处于展开态才列举一次，每条 `session.capsule.section` 贡献一个区块，
 * 不需要先选中入口；草稿态、收起态、无宿主服务上下文与目录未宣告都不挂载，也不发请求。
 */
const listCalls = vi.hoisted(() => [] as Array<Record<string, unknown>>);
const snapshotCalls = vi.hoisted(() => [] as Array<Record<string, unknown>>);
const capsuleSlotsEnabled = vi.hoisted(() => ({ value: false }));
const servicesAvailable = vi.hoisted(() => ({ value: false }));
const listedPanels = vi.hoisted(() => ({ value: [] as Array<Record<string, unknown>> }));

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
vi.mock("../hooks/useNativePluginPanel.js", () => ({
  useNativePluginPanelList: (input: Record<string, unknown>) => {
    listCalls.push(input);
    return { loading: false, panels: listedPanels.value };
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
vi.mock("./NativePluginPanelContent.js", () => ({
  NativePluginPanelContent: () => null,
}));

function render(
  props: Partial<React.ComponentProps<typeof NativePluginCapsuleSections>> = {},
): string {
  return renderToStaticMarkup(
    <ZCodeIntlProvider initialLocale="zh-CN">
      <NativePluginCapsuleSections
        enabled
        sessionId="session-1"
        workspacePath="D:/work/a"
        {...props}
      />
    </ZCodeIntlProvider>,
  );
}

/** 用例显式设置目录装配位与服务上下文。 */
function withMounted(run: () => void): void {
  servicesAvailable.value = true;
  capsuleSlotsEnabled.value = true;
  try {
    run();
  } finally {
    servicesAvailable.value = false;
    capsuleSlotsEnabled.value = false;
  }
}

function section(contributionId: string, pluginId = "sample"): Record<string, unknown> {
  return {
    contributionId,
    pluginId,
    slot: "session.capsule.section",
    title: `Section ${contributionId}`,
  };
}

beforeEach(() => {
  listCalls.length = 0;
  snapshotCalls.length = 0;
  listedPanels.value = [];
});

describe("原生插件胶囊展开区块", () => {
  it("草稿态（无会话）不挂载，也不列举", () => {
    expect(render({ sessionId: null })).toBe("");
    expect(listCalls).toEqual([]);
  });

  it("收起态不挂载，也不列举", () => {
    expect(render({ enabled: false })).toBe("");
    expect(listCalls).toEqual([]);
  });

  it("没有宿主服务上下文时不挂载，也不抛错", () => {
    expect(render()).toBe("");
    expect(listCalls).toEqual([]);
  });

  it("目录未宣告装配时即使有服务上下文也不列举", () => {
    servicesAvailable.value = true;
    try {
      expect(render()).toBe("");
      expect(listCalls).toEqual([]);
    } finally {
      servicesAvailable.value = false;
    }
  });

  it("宣告可用后按 session.capsule.section 列举一次，每条贡献一个区块", () => {
    listedPanels.value = [
      section("zeta", "b-plugin"),
      // 其它扩展点的贡献不会被当成展开区块。
      { contributionId: "entry", pluginId: "b-plugin", slot: "session.capsule.entry", title: "E" },
      section("alpha", "a-plugin"),
    ];
    withMounted(() => {
      const html = render();
      expect(html).toContain('data-testid="native-plugin-capsule-sections"');
      expect(html.match(/data-testid="native-plugin-capsule-section"/gu)).toHaveLength(2);
      expect(html).toContain("native-plugin-capsule:a-plugin/alpha");
      expect(html).toContain("native-plugin-capsule:b-plugin/zeta");
      // 排序按插件与贡献，与列举顺序无关。
      expect(html.indexOf("native-plugin-capsule:a-plugin/alpha")).toBeLessThan(
        html.indexOf("native-plugin-capsule:b-plugin/zeta"),
      );
      expect(html).not.toContain("native-plugin-capsule:b-plugin/entry");
    });
    expect(listCalls).toHaveLength(1);
    expect(listCalls[0]).toMatchObject({
      enabled: true,
      sessionId: "session-1",
      slot: "session.capsule.section",
      workspacePath: "D:/work/a",
    });
    expect(snapshotCalls.map((call) => call.contributionId)).toEqual(["alpha", "zeta"]);
    for (const call of snapshotCalls) {
      expect(call).toMatchObject({ enabled: true, slot: "session.capsule.section" });
    }
  });

  it("自动挂载的区块数有界", () => {
    listedPanels.value = Array.from(
      { length: NATIVE_PLUGIN_CAPSULE_SECTION_LIMIT + 2 },
      (_, index) => section(`section-${String(index).padStart(2, "0")}`),
    );
    withMounted(() => {
      const html = render();
      expect(html.match(/data-testid="native-plugin-capsule-section"/gu)).toHaveLength(
        NATIVE_PLUGIN_CAPSULE_SECTION_LIMIT,
      );
    });
    expect(snapshotCalls).toHaveLength(NATIVE_PLUGIN_CAPSULE_SECTION_LIMIT);
  });

  it("没有展开区块贡献时不渲染容器", () => {
    listedPanels.value = [
      { contributionId: "entry", pluginId: "sample", slot: "session.capsule.entry", title: "E" },
    ];
    withMounted(() => {
      expect(render()).toBe("");
    });
    expect(snapshotCalls).toEqual([]);
  });
});
