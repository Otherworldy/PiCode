import type { PluginUiNode } from "@picode/plugin-sdk";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import enUS from "@/i18n/locales/en-US.js";
import { OpenedSectionBody } from "./NativePluginSections.js";
import {
  installedPluginSections,
  sectionListTarget,
  sectionOpenTarget,
} from "./native-plugin-sections/sectionTargets.js";

/**
 * 额度用尽后的区块展示：动作保留文案但全部不可触发，只留一个用既有 i18n 文案标注的
 * 显式重新加载。该包没有 DOM 环境，交互时序由 `sectionRenewalRequired` 的单测覆盖，
 * 这里只断言渲染期的禁用态与按钮文案。
 */
const view: PluginUiNode = { type: "button", title: "Save", action: "save" };
const retryLabel = enUS["pluginUi.retry"] ?? "";

function render(renewalRequired: boolean, receiptMessage?: string): string {
  return renderToStaticMarkup(
    <ZCodeIntlProvider initialLocale="en-US">
      <OpenedSectionBody
        allowedActions={["save"]}
        onInvoke={vi.fn(async () => ({ status: "ok" as const }))}
        onRenew={vi.fn()}
        renewalRequired={renewalRequired}
        renewing={false}
        retryLabel={retryLabel}
        view={view}
        {...(receiptMessage === undefined ? {} : { receiptMessage })}
      />
    </ZCodeIntlProvider>,
  );
}

describe("native plugin section body", () => {
  it("carries a selected session only on a session row open", () => {
    const workspace = { workspacePath: "/fixture" };
    const open = { contributionId: "row", pluginId: "probe@local", workspace };
    expect(sectionOpenTarget({ ...open, sessionId: "session-1", slot: "session.row" })).toEqual({
      kind: "openSection",
      workspace,
      pluginId: "probe@local",
      contributionId: "row",
      slot: "session.row",
      sessionId: "session-1",
    });
    // 其它槽位、设置区块与不带目标的旧调用方都不发送该字段（整个打开仍有效）。
    for (const target of [
      sectionOpenTarget({ ...open, sessionId: "session-1", slot: "workspace.git.actions" }),
      sectionOpenTarget({ ...open, sessionId: "session-1", slot: undefined }),
      sectionOpenTarget({ ...open, sessionId: undefined, slot: "session.row" }),
    ]) {
      expect(Object.hasOwn(target, "sessionId")).toBe(false);
    }
  });
  it("carries a selected project member only on a project menu open", () => {
    const workspace = { workspacePath: "/fixture" };
    const open = { contributionId: "menu", pluginId: "probe@local", workspace };
    expect(sectionOpenTarget({ ...open, memberId: "member-alpha", slot: "project.menu" })).toEqual({
      kind: "openSection",
      workspace,
      pluginId: "probe@local",
      contributionId: "menu",
      slot: "project.menu",
      memberId: "member-alpha",
    });
    // 其它槽位、设置区块与不带目标的调用方都不发送该字段（整个打开仍有效）。
    for (const target of [
      sectionOpenTarget({ ...open, memberId: "member-alpha", slot: "project.row" }),
      sectionOpenTarget({ ...open, memberId: "member-alpha", slot: "session.row" }),
      sectionOpenTarget({ ...open, memberId: "member-alpha", slot: undefined }),
      sectionOpenTarget({ ...open, memberId: undefined, slot: "project.menu" }),
    ]) {
      expect(Object.hasOwn(target, "memberId")).toBe(false);
    }
    // 会话目标也不会搭上成员打开：两个选择器各归自己的槽位。
    const both = sectionOpenTarget({
      ...open,
      memberId: "member-alpha",
      sessionId: "session-1",
      slot: "session.row",
    });
    expect(Object.hasOwn(both, "memberId")).toBe(false);
    expect(Object.hasOwn(both, "sessionId")).toBe(true);
  });

  it("scopes installed plugin detail listing and opening to the viewed plugin", () => {
    const workspace = { workspacePath: "/fixture" };
    const detail = "probe@local";
    const other = "other@local";
    // 列举：只有 plugins.detail 发送目标，且缺目标时不发请求。
    expect(
      sectionListTarget({ workspace, slot: "plugins.detail", installedPluginId: detail }),
    ).toEqual({
      kind: "listSections",
      workspace,
      slot: "plugins.detail",
      installedPluginId: detail,
    });
    expect(sectionListTarget({ workspace, slot: "plugins.detail" })).toBeUndefined();
    expect(
      sectionListTarget({ workspace, slot: "workspace.git.actions", installedPluginId: detail }),
    ).toBeUndefined();
    expect(
      sectionListTarget({ workspace, pluginId: detail, installedPluginId: other }),
    ).toBeUndefined();
    expect(sectionListTarget({ workspace, pluginId: detail })).toEqual({
      kind: "listSections",
      workspace,
      pluginId: detail,
    });

    // 打开：目标只随 plugins.detail 送出；其它槽位与缺目标时都不携带该字段。
    const open = { contributionId: "detail", pluginId: detail, workspace };
    expect(
      sectionOpenTarget({ ...open, slot: "plugins.detail", installedPluginId: detail }),
    ).toEqual({
      kind: "openSection",
      workspace,
      pluginId: detail,
      contributionId: "detail",
      slot: "plugins.detail",
      installedPluginId: detail,
    });
    for (const target of [
      sectionOpenTarget({ ...open, slot: "plugins.detail" }),
      sectionOpenTarget({ ...open, slot: "workspace.git.actions", installedPluginId: detail }),
      sectionOpenTarget({ ...open, slot: undefined, installedPluginId: detail }),
    ]) {
      expect(Object.hasOwn(target, "installedPluginId")).toBe(false);
    }

    // 列表结果再按目标过滤：另一个已安装插件的项不会被投影。
    const sections = [{ pluginId: detail }, { pluginId: other }];
    expect(installedPluginSections(sections, detail)).toEqual([{ pluginId: detail }]);
    expect(installedPluginSections(sections, undefined)).toEqual(sections);
  });

  it("keeps declared actions triggerable while the instance still accepts commands", () => {
    const markup = render(false);
    expect(markup).not.toContain('disabled=""');
    expect(markup).not.toContain(retryLabel);
  });

  it("disables every action and offers one explicit reload once the instance is exhausted", () => {
    const markup = render(true);
    expect(markup).toContain('disabled=""');
    expect(markup).toContain(retryLabel);
  });

  it("announces a bounded notice for an unconfirmed write without offering a retry", () => {
    const markup = render(false, enUS["nativePluginSection.receipt.unknown"]);
    expect(markup).toContain('data-testid="native-plugin-section-receipt"');
    expect(markup).toContain(enUS["nativePluginSection.receipt.unknown"] ?? "");
    expect(markup).not.toContain(retryLabel);
  });

  it("announces nothing when the write carried no receipt notice", () => {
    expect(render(false)).not.toContain("native-plugin-section-receipt");
  });
});
