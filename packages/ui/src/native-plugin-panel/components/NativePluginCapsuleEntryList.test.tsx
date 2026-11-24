import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import enUS from "@/i18n/locales/en-US.js";
import type { NativePluginCapsuleRef } from "../contract.js";
import { buildNativePluginCapsuleEntryId } from "../domain/capsule.js";
import { NativePluginCapsuleEntryList } from "./NativePluginCapsuleEntryList.js";

/**
 * 收起态胶囊里的插件入口：每个胶囊贡献一个紧凑入口，按 Host 顺序排列，
 * 标题与来源都来自已授权快照。开合属于本客户端，点击只选择本次要展开的贡献。
 */
const entries: NativePluginCapsuleRef[] = [
  { contributionId: "entry", pluginId: "sample", slot: "session.capsule.entry", title: "Build" },
  {
    contributionId: "second",
    pluginId: "com.example.a-very-long-plugin-identifier",
    slot: "session.capsule.entry",
    title: "A very long translated capsule entry that must not overflow",
  },
];

function render(node: React.ReactNode): string {
  return renderToStaticMarkup(<ZCodeIntlProvider initialLocale="en-US">{node}</ZCodeIntlProvider>);
}

describe("原生插件胶囊入口", () => {
  it("每个胶囊贡献一个入口，窄宽度下标题可收缩且截断", () => {
    const markup = render(<NativePluginCapsuleEntryList entries={entries} onSelect={vi.fn()} />);
    expect(markup.match(/data-capsule-entry=/g)).toHaveLength(2);
    expect(markup).toContain(
      `data-capsule-entry="${buildNativePluginCapsuleEntryId(entries[0]!)}"`,
    );
    // 入口与胶囊摘要同高；标题可截断，插件来源仍然可见。
    expect(markup).toContain("truncate");
    expect(markup).toContain("com.example.a-very-long-plugin-identifier");
    expect(markup).not.toContain('aria-pressed="true"');
  });

  it("选中态只标注当前贡献，不改变其它入口", () => {
    const markup = render(
      <NativePluginCapsuleEntryList
        entries={entries}
        onSelect={vi.fn()}
        selectedId={buildNativePluginCapsuleEntryId(entries[1]!)}
      />,
    );
    expect(markup.match(/aria-pressed="true"/g)).toHaveLength(1);
    expect(markup).toContain("A very long translated capsule entry");
  });

  it("没有胶囊贡献时不渲染空分组", () => {
    expect(render(<NativePluginCapsuleEntryList entries={[]} onSelect={vi.fn()} />)).toBe("");
  });

  it("入口的无障碍名称同时给出插件来源与入口标题", () => {
    const markup = render(
      <NativePluginCapsuleEntryList entries={[entries[0]!]} onSelect={vi.fn()} />,
    );
    const label = (enUS["nativePluginPanel.capsuleEntry"] ?? "")
      .replace("{title}", "Build")
      .replace("{pluginId}", "sample");
    expect(label).not.toBe("");
    expect(markup).toContain(label);
  });
});
