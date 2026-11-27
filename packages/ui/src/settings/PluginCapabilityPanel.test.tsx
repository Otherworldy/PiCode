import type { IPluginManagementService } from "@picode/services";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import enUS from "@/i18n/locales/en-US.js";
import zhCN from "@/i18n/locales/zh-CN.js";
import { PluginCapabilityPanel } from "./PluginCapabilityPanel.js";
import { buildGrantAllCapabilitiesParams } from "./pluginCapabilityPanelModel.js";

/**
 * 成形状能力授权的界面边界：目标不是本机 Desktop Host 时只说明不能在此办理，
 * 不请求 v2 形状、不渲染 UI 能力授权入口；legacy kind 级授权保持原样。
 *
 * store 用最小替身：静态渲染拿不到 effect 与 zustand 的客户端快照，
 * 这里只验证「按目标能力决定渲染什么」这一段。
 */
const storeState = {
  localDesktopHost: false,
  pluginService: {
    getPluginCapabilities: vi.fn(),
    grantPluginCapabilities: vi.fn(),
    revokePluginCapabilities: vi.fn(),
  } as unknown as IPluginManagementService,
  remoteSessionId: null as string | null,
  workspaceIdentity: undefined as string | undefined,
  workspacePath: "/workspace-a",
};

vi.mock("@/store/pluginManagementStore.js", () => ({
  usePluginManagementStore: <T,>(selector: (state: typeof storeState) => T): T =>
    selector(storeState),
}));

function render(localDesktopHost: boolean): string {
  storeState.localDesktopHost = localDesktopHost;
  return renderToStaticMarkup(
    <ZCodeIntlProvider initialLocale="en-US">
      <PluginCapabilityPanel enabled installed pluginId="sample@picode-local" />
    </ZCodeIntlProvider>,
  );
}

beforeEach(() => {
  storeState.localDesktopHost = false;
});

describe("plugin capability panel host boundary", () => {
  it("hides the local-Desktop hint on a local Desktop target", () => {
    const markup = render(true);
    expect(markup).not.toContain(enUS["settings.plugins.capability.localHostOnly"]);
  });

  it("explains the boundary elsewhere and renders no shaped grant entry", () => {
    const markup = render(false);
    expect(markup).toContain(enUS["settings.plugins.capability.localHostOnly"]);
    expect(markup).not.toContain('data-testid="plugin-ui-capabilities"');
    expect(markup).not.toContain("plugin-capability-grant-session.read");
  });

  it("explains global per-plugin grant semantics across workspaces in en-US and zh-CN", () => {
    const enMarkup = render(true);
    expect(enMarkup).toContain(enUS["settings.plugins.capability.description"]);
    expect(enUS["settings.plugins.capability.description"]).toContain("globally");
    expect(zhCN["settings.plugins.capability.description"]).toContain("全局授权");
    expect(enUS["settings.plugins.capability.grantAll"]).toBeTruthy();
    expect(zhCN["settings.plugins.capability.grantAll"]).toBeTruthy();
  });

  it("builds a single atomic grant-all payload covering ungranted kind and UI capabilities", () => {
    const params = buildGrantAllCapabilitiesParams({
      base: { pluginId: "picode-memory@picode-plugins-official", workspacePath: "/ws-a" },
      localDesktopHost: true,
      protocolVersion: 2,
      state: {
        pluginId: "picode-memory@picode-plugins-official",
        epoch: 1,
        installDigest: "d".repeat(64),
        installIdentity: "i".repeat(64),
        capabilities: [
          { kind: "ask", contributionIds: ["a"], requestedVersion: 1, required: true, state: "pending" },
          { kind: "mode", contributionIds: ["m"], requestedVersion: 1, required: true, state: "granted" },
        ],
        uiCapabilities: [
          {
            id: "app.models.read",
            version: 1,
            scope: "app",
            available: true,
            required: false,
            contributionIds: ["memory-pane"],
            state: "granted",
          },
          {
            id: "workspace.files.write",
            version: 1,
            scope: "workspace",
            pathPrefixes: [".pi/memory"],
            available: true,
            required: true,
            contributionIds: ["memory-pane"],
            state: "pending",
          },
          {
            id: "plugin.config.write",
            version: 1,
            scope: "workspace",
            available: true,
            required: true,
            contributionIds: ["memory-pane"],
            state: "revoked",
          },
        ],
      },
    });
    expect(params).toEqual({
      pluginId: "picode-memory@picode-plugins-official",
      workspacePath: "/ws-a",
      capabilities: ["ask"],
      expectedInstallDigest: "d".repeat(64),
      expectedInstallIdentity: "i".repeat(64),
      protocolVersion: 2,
      uiCapabilities: [
        { id: "workspace.files.write", pathPrefixes: [".pi/memory"], scope: "workspace", version: 1 },
        { id: "plugin.config.write", scope: "workspace", version: 1 },
      ],
    });
  });
});
