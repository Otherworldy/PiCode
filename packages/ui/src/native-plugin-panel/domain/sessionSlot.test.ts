import { describe, expect, it, vi } from "vitest";
import type { NativePluginPanelRef } from "../contract.js";
import {
  buildNativePluginSessionMountEntryId,
  isNativePluginSessionMountSupported,
  projectNativePluginSessionMountRefs,
} from "./sessionSlot.js";

/**
 * 会话级挂载点（页头、输入工具栏、消息操作栏、工具附页）的贡献投影
 * （见 docs/specs/picode-native-plugin-session-header-composer.md、
 * docs/specs/picode-native-plugin-session-message-actions.md 与
 * docs/specs/picode-native-plugin-session-tool-detail.md）。
 * 投影只认 Host 回报的扩展点：不猜贡献意图，也不把 `session.panel` 或胶囊内容复用进来。
 */
const panels: NativePluginPanelRef[] = [
  { contributionId: "panel", pluginId: "sample", slot: "session.panel", title: "Side panel" },
  { contributionId: "entry", pluginId: "sample", slot: "session.capsule.entry", title: "Entry" },
  { contributionId: "header", pluginId: "sample", slot: "session.header", title: "Header" },
  {
    contributionId: "toolbar",
    pluginId: "sample",
    slot: "session.composer.toolbar",
    title: "Toolbar",
  },
  {
    contributionId: "annotate",
    pluginId: "sample",
    slot: "session.message.actions",
    title: "Annotate",
  },
  {
    contributionId: "inspect",
    pluginId: "sample",
    slot: "session.tool.detail",
    title: "Inspect",
  },
];

/** 测试目录分别覆盖支持四个会话级挂载点的 Host 与旧 Host。 */
const mountSlotsEnabled = vi.hoisted(() => ({ value: false }));
vi.mock("@picode/plugin-sdk", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@picode/plugin-sdk")>();
  return {
    ...actual,
    // 只翻转四个会话级装配位，其余扩展点与生产目录完全一致。
    getPluginUiSlot: (id: string) => {
      const slot = actual.getPluginUiSlot(id);
      const mount =
        id === "session.header" ||
        id === "session.composer.toolbar" ||
        id === "session.message.actions" ||
        id === "session.tool.detail";
      return slot && mount ? { ...slot, supported: mountSlotsEnabled.value } : slot;
    },
  };
});

describe("原生插件页头与工具条挂载点投影", () => {
  it("只取 Host 回报为对应扩展点的贡献", () => {
    expect(
      projectNativePluginSessionMountRefs({ panels, slot: "session.header" }).map(
        (ref) => ref.contributionId,
      ),
    ).toEqual(["header"]);
    expect(
      projectNativePluginSessionMountRefs({ panels, slot: "session.composer.toolbar" }).map(
        (ref) => ref.contributionId,
      ),
    ).toEqual(["toolbar"]);
    // 消息操作栏只取自己那个扩展点：页头与工具条贡献不会被错挂进去。
    expect(
      projectNativePluginSessionMountRefs({ panels, slot: "session.message.actions" }).map(
        (ref) => ref.contributionId,
      ),
    ).toEqual(["annotate"]);
    // 工具附页同样只取自己那个扩展点。
    expect(
      projectNativePluginSessionMountRefs({ panels, slot: "session.tool.detail" }).map(
        (ref) => ref.contributionId,
      ),
    ).toEqual(["inspect"]);
  });

  it("没有回报扩展点的旧 Host 不投影任何贡献", () => {
    const legacy: NativePluginPanelRef[] = [
      { contributionId: "panel", pluginId: "sample", title: "Side panel" },
    ];
    expect(projectNativePluginSessionMountRefs({ panels: legacy, slot: "session.header" })).toEqual(
      [],
    );
    expect(
      projectNativePluginSessionMountRefs({ panels: legacy, slot: "session.composer.toolbar" }),
    ).toEqual([]);
    expect(
      projectNativePluginSessionMountRefs({ panels: legacy, slot: "session.message.actions" }),
    ).toEqual([]);
    expect(
      projectNativePluginSessionMountRefs({ panels: legacy, slot: "session.tool.detail" }),
    ).toEqual([]);
  });

  it("按插件再按贡献排序，并对重复回执去重", () => {
    const duplicated: NativePluginPanelRef[] = [
      { contributionId: "zeta", pluginId: "b.plugin", slot: "session.header", title: "Zeta" },
      { contributionId: "alpha", pluginId: "c.plugin", slot: "session.header", title: "Alpha" },
      { contributionId: "beta", pluginId: "a.plugin", slot: "session.header", title: "Beta" },
      { contributionId: "zeta", pluginId: "b.plugin", slot: "session.header", title: "Zeta" },
    ];
    expect(
      projectNativePluginSessionMountRefs({ panels: duplicated, slot: "session.header" }).map(
        (ref) => buildNativePluginSessionMountEntryId(ref),
      ),
    ).toEqual([
      buildNativePluginSessionMountEntryId({ contributionId: "beta", pluginId: "a.plugin" }),
      buildNativePluginSessionMountEntryId({ contributionId: "zeta", pluginId: "b.plugin" }),
      buildNativePluginSessionMountEntryId({ contributionId: "alpha", pluginId: "c.plugin" }),
    ]);
  });

  it("目录未宣告装配时不挂载，切换 supported 后仍只接受这四个扩展点", () => {
    expect(isNativePluginSessionMountSupported("session.header")).toBe(false);
    expect(isNativePluginSessionMountSupported("session.composer.toolbar")).toBe(false);
    // 消息操作栏装配点已接上，但真实双端验收完成前目录仍是不可用。
    expect(isNativePluginSessionMountSupported("session.message.actions")).toBe(false);
    // 工具附页与消息操作栏一样：未完成双端 ZIP 验收前目录保持不可用。
    expect(isNativePluginSessionMountSupported("session.tool.detail")).toBe(false);
    // 其余扩展点的可用性不受测试替身影响：`session.panel` 在生产目录里仍不可用。
    expect(isNativePluginSessionMountSupported("session.panel" as never)).toBe(false);

    mountSlotsEnabled.value = true;
    try {
      expect(isNativePluginSessionMountSupported("session.header")).toBe(true);
      expect(isNativePluginSessionMountSupported("session.composer.toolbar")).toBe(true);
      expect(isNativePluginSessionMountSupported("session.message.actions")).toBe(true);
      expect(isNativePluginSessionMountSupported("session.tool.detail")).toBe(true);
      expect(isNativePluginSessionMountSupported("session.panel" as never)).toBe(false);
    } finally {
      mountSlotsEnabled.value = false;
    }
  });

  it("入口标识只含插件与贡献，同一贡献在两个挂载点使用同一份键", () => {
    const ref = { contributionId: "header", pluginId: "sample" };
    expect(buildNativePluginSessionMountEntryId(ref)).toBe(
      "native-plugin-session-slot:sample/header",
    );
  });
});
