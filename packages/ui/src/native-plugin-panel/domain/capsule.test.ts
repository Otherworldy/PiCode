import { NATIVE_PLUGIN_PANEL_RUNNER_INSTANCE_LIMIT } from "@picode/shared";
import { describe, expect, it, vi } from "vitest";
import {
  NATIVE_PLUGIN_CAPSULE_SECTION_LIMIT,
  NATIVE_PLUGIN_CAPSULE_SECTION_RESERVED_INSTANCES,
  type NativePluginCapsuleRef,
  type NativePluginPanelRef,
} from "../contract.js";
import {
  buildNativePluginCapsuleEntryId,
  isNativePluginCapsuleSlotSupported,
  projectNativePluginCapsuleRefs,
  projectNativePluginCapsuleSections,
  resolveNativePluginCapsuleBodyRef,
} from "./capsule.js";

/**
 * 会话状态胶囊的贡献投影（见 docs/specs/picode-native-plugin-session-capsule.md）。
 * 投影只认 Host 回报的扩展点：不猜贡献意图，也不把 `session.panel` 复用成胶囊内容。
 * 入口到正文的绑定只认列举回执的 `bodyContributionId`（贡献 ID 在插件内唯一）。
 */
const panels: NativePluginPanelRef[] = [
  { contributionId: "panel", pluginId: "sample", slot: "session.panel", title: "Side panel" },
  { contributionId: "entry", pluginId: "sample", slot: "session.capsule.entry", title: "Entry" },
  { contributionId: "body", pluginId: "sample", slot: "session.capsule.body", title: "Body" },
  {
    contributionId: "section",
    pluginId: "sample",
    slot: "session.capsule.section",
    title: "Section",
  },
];

/** 测试目录分别覆盖支持胶囊的 Host 与旧 Host。 */
const capsuleSlotsEnabled = vi.hoisted(() => ({ value: false }));
vi.mock("@picode/plugin-sdk", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@picode/plugin-sdk")>();
  return {
    ...actual,
    // 只翻转胶囊装配位，其余扩展点与生产目录完全一致。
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

function entry(overrides: Partial<NativePluginCapsuleRef> = {}): NativePluginCapsuleRef {
  return {
    bodyContributionId: "body",
    contributionId: "entry",
    pluginId: "sample",
    slot: "session.capsule.entry",
    title: "Entry",
    ...overrides,
  };
}

describe("原生插件胶囊投影", () => {
  it("只取 Host 回报为胶囊入口、正文或展开区块的贡献，其余扩展点不进胶囊", () => {
    expect(
      projectNativePluginCapsuleRefs({ panels, slot: "session.capsule.entry" }).map(
        (ref) => ref.contributionId,
      ),
    ).toEqual(["entry"]);
    expect(
      projectNativePluginCapsuleRefs({ panels, slot: "session.capsule.body" }).map(
        (ref) => ref.contributionId,
      ),
    ).toEqual(["body"]);
    expect(
      projectNativePluginCapsuleRefs({ panels, slot: "session.capsule.section" }).map(
        (ref) => ref.contributionId,
      ),
    ).toEqual(["section"]);
  });

  it("Host 未回报扩展点时不投影任何贡献（fail closed）", () => {
    // 旧 Host 的列举结果没有 slot 字段：胶囊因此保持空，不把侧栏面板错挂进胶囊。
    expect(
      projectNativePluginCapsuleRefs({
        panels: [{ contributionId: "panel", pluginId: "sample", title: "Side panel" }],
        slot: "session.capsule.entry",
      }),
    ).toEqual([]);
  });

  it("按插件与贡献确定性排序，同一贡献只出现一次", () => {
    const refs = projectNativePluginCapsuleRefs({
      panels: [
        { contributionId: "zeta", pluginId: "b-plugin", slot: "session.capsule.body", title: "Z" },
        { contributionId: "alpha", pluginId: "b-plugin", slot: "session.capsule.body", title: "A" },
        { contributionId: "alpha", pluginId: "a-plugin", slot: "session.capsule.body", title: "A" },
        { contributionId: "zeta", pluginId: "b-plugin", slot: "session.capsule.body", title: "Z" },
      ],
      slot: "session.capsule.body",
    });
    expect(refs.map((ref) => `${ref.pluginId}/${ref.contributionId}`)).toEqual([
      "a-plugin/alpha",
      "b-plugin/alpha",
      "b-plugin/zeta",
    ]);
  });

  it("目录未宣告装配时客户端不列举也不渲染胶囊贡献", () => {
    // 模拟旧 Host 的目录没有公开胶囊扩展点。
    expect(isNativePluginCapsuleSlotSupported("session.capsule.entry")).toBe(false);
    expect(isNativePluginCapsuleSlotSupported("session.capsule.body")).toBe(false);
    // 展开区块只发布契约：真实 Electron 与配对 Web 的 ZIP 验收完成前目录仍不可用。
    expect(isNativePluginCapsuleSlotSupported("session.capsule.section")).toBe(false);
  });

  it("测试构建可以临时打开胶囊装配位，其它扩展点不受影响", () => {
    capsuleSlotsEnabled.value = true;
    try {
      expect(isNativePluginCapsuleSlotSupported("session.capsule.entry")).toBe(true);
      expect(isNativePluginCapsuleSlotSupported("session.capsule.body")).toBe(true);
      expect(isNativePluginCapsuleSlotSupported("session.capsule.section")).toBe(true);
    } finally {
      capsuleSlotsEnabled.value = false;
    }
    expect(isNativePluginCapsuleSlotSupported("session.capsule.entry")).toBe(false);
    expect(isNativePluginCapsuleSlotSupported("session.capsule.body")).toBe(false);
    expect(isNativePluginCapsuleSlotSupported("session.capsule.section")).toBe(false);
  });

  it("入口标识只含插件与贡献，不携带授权或代次", () => {
    expect(buildNativePluginCapsuleEntryId({ contributionId: "entry", pluginId: "sample" })).toBe(
      "native-plugin-capsule:sample/entry",
    );
  });
});

describe("胶囊入口到正文的绑定", () => {
  it("正文目标取入口回执的 bodyContributionId，而不是入口自己的 ID", () => {
    // 真实用例里两个 ID 必然不同：注册表按插件拒绝重复贡献 ID。
    expect(resolveNativePluginCapsuleBodyRef(entry())).toEqual({
      contributionId: "body",
      pluginId: "sample",
    });
    expect(
      resolveNativePluginCapsuleBodyRef(entry({ bodyContributionId: "another-body" })),
    ).toEqual({ contributionId: "another-body", pluginId: "sample" });
  });

  it("没有绑定、指向自己或不是入口扩展点时都不打开正文", () => {
    for (const ref of [
      null,
      undefined,
      entry({ bodyContributionId: undefined }),
      entry({ bodyContributionId: "   " }),
      entry({ bodyContributionId: "entry" }),
      // 正文扩展点即使被别人带上绑定字段，也不是可展开的入口。
      entry({ contributionId: "body", slot: "session.capsule.body" }),
      // Host 回执理论上不会把入口报成侧栏面板；真出现了也不能当正文目标。
      { ...entry(), slot: "session.panel" } as unknown as NativePluginCapsuleRef,
    ]) {
      expect(resolveNativePluginCapsuleBodyRef(ref)).toBeNull();
    }
  });

  it("列举回执的 bodyContributionId 会被投影保留", () => {
    const refs = projectNativePluginCapsuleRefs({
      panels: [
        {
          bodyContributionId: "body",
          contributionId: "entry",
          pluginId: "sample",
          slot: "session.capsule.entry",
          title: "Entry",
        },
      ],
      slot: "session.capsule.entry",
    });
    expect(refs.map((ref) => ref.bodyContributionId)).toEqual(["body"]);
    expect(resolveNativePluginCapsuleBodyRef(refs[0])).toEqual({
      contributionId: "body",
      pluginId: "sample",
    });
  });
});

describe("胶囊展开区块", () => {
  it("只取 Host 回报为展开区块的贡献，入口与正文不会被当成区块", () => {
    expect(projectNativePluginCapsuleSections(panels).map((ref) => ref.contributionId)).toEqual([
      "section",
    ]);
    // 没有 slot 的旧 Host 回执同样不投影。
    expect(
      projectNativePluginCapsuleSections([
        { contributionId: "section", pluginId: "sample", title: "Section" },
      ]),
    ).toEqual([]);
  });

  it("按插件与贡献确定性排序，并按上限截断自动挂载的区块数", () => {
    const many = Array.from({ length: NATIVE_PLUGIN_CAPSULE_SECTION_LIMIT + 3 }, (_, index) => ({
      contributionId: `section-${String(index).padStart(2, "0")}`,
      pluginId: "sample",
      slot: "session.capsule.section" as const,
      title: `Section ${index}`,
    }));
    const refs = projectNativePluginCapsuleSections([...many].reverse());
    expect(refs).toHaveLength(NATIVE_PLUGIN_CAPSULE_SECTION_LIMIT);
    expect(refs.map((ref) => ref.contributionId)).toEqual(
      many.slice(0, NATIVE_PLUGIN_CAPSULE_SECTION_LIMIT).map((ref) => ref.contributionId),
    );
  });

  it("上限低于共享 runner 实例预算，给选中的入口→正文留下实例", () => {
    // 自动区块与胶囊正文、侧栏面板共用同一份额度：吃满时用户点开的正文只会拿到
    // `unavailable`，所以上限必须与预算有差额，且差额就是那份显式保留量。
    expect(NATIVE_PLUGIN_CAPSULE_SECTION_LIMIT).toBeGreaterThan(0);
    expect(
      NATIVE_PLUGIN_CAPSULE_SECTION_LIMIT + NATIVE_PLUGIN_CAPSULE_SECTION_RESERVED_INSTANCES,
    ).toBe(NATIVE_PLUGIN_PANEL_RUNNER_INSTANCE_LIMIT);
  });
});
