import type { IPluginManagementService } from "@picode/services";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import enUS from "@/i18n/locales/en-US.js";
import { PluginCapabilityPanel } from "./PluginCapabilityPanel.js";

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
});
