import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import enUS from "@/i18n/locales/en-US.js";
import type { NativePluginSessionMountRef } from "../domain/sessionSlot.js";
import { buildNativePluginSessionMountEntryId } from "../domain/sessionSlot.js";
import { NativePluginSessionSlotEntryList } from "./NativePluginSessionSlotEntryList.js";

/**
 * 页头与输入工具栏的插件入口组
 * （见 docs/specs/picode-native-plugin-session-header-composer.md）。
 * 每个贡献一个紧凑入口，标题与来源都来自列举回执；浮层正文只在打开的那一项挂载。
 */
const entries: NativePluginSessionMountRef[] = [
  { contributionId: "header", pluginId: "sample", slot: "session.header", title: "Checks" },
  {
    contributionId: "toolbar",
    pluginId: "com.example.a-very-long-plugin-identifier",
    slot: "session.header",
    title: "A very long translated session header entry that must not overflow",
  },
];

function render(node: React.ReactNode): string {
  return renderToStaticMarkup(<ZCodeIntlProvider initialLocale="en-US">{node}</ZCodeIntlProvider>);
}

function renderList(
  props: Partial<React.ComponentProps<typeof NativePluginSessionSlotEntryList>> = {},
): string {
  return render(
    <NativePluginSessionSlotEntryList
      entries={entries}
      onOpenChange={vi.fn()}
      openId={null}
      renderBody={() => <span data-testid="body" />}
      slot="session.header"
      {...props}
    />,
  );
}

describe("原生插件页头与工具条入口", () => {
  it("每个贡献一个入口，标题可截断且窄屏限宽", () => {
    const markup = renderList();
    expect(markup.match(/data-session-slot-entry=/g)).toHaveLength(2);
    expect(markup).toContain(
      `data-session-slot-entry="${buildNativePluginSessionMountEntryId(entries[0]!)}"`,
    );
    expect(markup).toContain('data-session-slot="session.header"');
    // 入口与工具条同高，标题可截断；窄屏先收窄上限，桌面再放宽。
    expect(markup).toContain("truncate");
    expect(markup).toContain("max-w-28");
    expect(markup).toContain("sm:max-w-40");
  });

  it("没有贡献时不渲染空分组", () => {
    expect(renderList({ entries: [] })).toBe("");
  });

  it("入口的无障碍名称同时给出插件来源与入口标题", () => {
    const markup = renderList({ entries: [entries[0]!] });
    const label = (enUS["nativePluginPanel.sessionHeaderEntry"] ?? "")
      .replace("{title}", "Checks")
      .replace("{pluginId}", "sample");
    expect(label).not.toBe("");
    expect(markup).toContain(label);
  });

  it("工具条入口与页头入口的文案可区分", () => {
    const markup = renderList({ entries: [entries[0]!], slot: "session.composer.toolbar" });
    const label = (enUS["nativePluginPanel.composerToolbarEntry"] ?? "")
      .replace("{title}", "Checks")
      .replace("{pluginId}", "sample");
    expect(label).not.toBe("");
    expect(markup).toContain(label);
    expect(markup).not.toContain(enUS["nativePluginPanel.sessionHeaderEntry"]);
  });

  it("没有打开任何入口时不挂载正文", () => {
    const renderBody = vi.fn(() => <span data-testid="body" />);
    const markup = renderList({ renderBody });
    expect(renderBody).not.toHaveBeenCalled();
    expect(markup).not.toContain('data-testid="body"');
    expect(markup).not.toContain("native-plugin-session-slot-popover");
  });

  it("只挂载打开的那一项正文", () => {
    const opened = buildNativePluginSessionMountEntryId(entries[1]!);
    // 显式保留正文回调的参数类型，才能验证挂载的是被选中的贡献。
    const renderBody = vi.fn<(entry: NativePluginSessionMountRef) => React.ReactNode>(() => (
      <span data-testid="body" />
    ));
    renderList({ openId: opened, renderBody });
    expect(renderBody).toHaveBeenCalledTimes(1);
    expect(renderBody.mock.calls[0]?.[0]).toMatchObject({
      contributionId: "toolbar",
      pluginId: "com.example.a-very-long-plugin-identifier",
    });
  });
});
