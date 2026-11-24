import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import { NativePluginCapsuleBody } from "./NativePluginCapsuleBody.js";

/**
 * 胶囊正文的挂载边界（见 docs/specs/picode-native-plugin-session-capsule.md）：
 * 正文只在已展开、目标会话有效且有宿主服务上下文时读取快照；草稿态、无服务上下文
 * 与收起态都不挂载，因此不发请求、不持有 runner 实例。
 * 挂载时必须按入口回执里的正文贡献 ID 与 `session.capsule.body` 读取，入口自己的 ID 不能当正文目标。
 */
const snapshotInputs = vi.hoisted(() => [] as Array<Record<string, unknown>>);
const capsuleSlotsEnabled = vi.hoisted(() => ({ value: false }));
const servicesAvailable = vi.hoisted(() => ({ value: false }));

vi.mock("@/hooks/useServices.js", () => ({
  useOptionalServices: () => (servicesAvailable.value ? {} : undefined),
}));
vi.mock("@picode/plugin-sdk", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@picode/plugin-sdk")>();
  return {
    ...actual,
    getPluginUiSlot: (id: string) => {
      const slot = actual.getPluginUiSlot(id);
      const capsule = id === "session.capsule.entry" || id === "session.capsule.body";
      return slot && capsule ? { ...slot, supported: capsuleSlotsEnabled.value } : slot;
    },
  };
});
vi.mock("../hooks/useNativePluginPanel.js", () => ({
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

function render(props: Partial<React.ComponentProps<typeof NativePluginCapsuleBody>> = {}): string {
  return renderToStaticMarkup(
    <ZCodeIntlProvider initialLocale="en-US">
      <NativePluginCapsuleBody
        contributionId="capsule-body"
        enabled
        pluginId="sample"
        sessionId="session-1"
        workspacePath="D:/work/a"
        {...props}
      />
    </ZCodeIntlProvider>,
  );
}

/** 用例显式设置目录装配位。 */
function withCapsuleEnabled(run: () => void): void {
  capsuleSlotsEnabled.value = true;
  try {
    run();
  } finally {
    capsuleSlotsEnabled.value = false;
  }
}

describe("原生插件胶囊正文", () => {
  it("草稿态（无会话）不挂载正文，也不读取快照", () => {
    expect(render({ sessionId: null })).toBe("");
  });

  it("收起态不挂载正文，展开后才读取一次快照", () => {
    expect(render({ enabled: false })).toBe("");
  });

  it("没有宿主服务上下文时不挂载，也不抛错", () => {
    expect(render()).toBe("");
  });

  it("目录未宣告装配时即使有服务上下文也不读取快照", () => {
    servicesAvailable.value = true;
    try {
      expect(render()).toBe("");
      expect(snapshotInputs).toEqual([]);
    } finally {
      servicesAvailable.value = false;
    }
  });

  it("展开时按入口声明并由 Host 裁决的正文 ID 读取 session.capsule.body", () => {
    servicesAvailable.value = true;
    withCapsuleEnabled(() => {
      try {
        const html = render();
        expect(html).toContain('data-testid="native-plugin-capsule-body"');
        expect(html).toContain("native-plugin-capsule:sample/capsule-body");
      } finally {
        servicesAvailable.value = false;
      }
    });
    expect(snapshotInputs).toHaveLength(1);
    expect(snapshotInputs[0]).toMatchObject({
      contributionId: "capsule-body",
      pluginId: "sample",
      sessionId: "session-1",
      slot: "session.capsule.body",
      workspacePath: "D:/work/a",
    });
  });
});
