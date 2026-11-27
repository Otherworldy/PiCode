import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import enUS from "@/i18n/locales/en-US.js";
import zhCN from "@/i18n/locales/zh-CN.js";
import { PiPluginsSection } from "./PiPluginsSection.js";
import { applyPiPluginsResult } from "./piPluginsResult.js";
import { usePiPluginUpdateStore } from "@/store/piPluginUpdateStore.js";
import type { ZCodePiPluginsResult } from "@picode/shared";

vi.mock("@/hooks/useWorkspaceServices.js", () => ({
  useWorkspaceServicesResolution: () => ({ services: {}, rpcReady: false, remoteSessionId: null }),
}));
vi.mock("./PiPluginConfigDialog.js", () => ({ PiPluginConfigDialog: () => null }));

type Update = NonNullable<ZCodePiPluginsResult["updates"]>[number];

function update(id: string): Update {
  return { id, scope: "user", name: id } as unknown as Update;
}

function emptyResult(overrides: Partial<ZCodePiPluginsResult> = {}): ZCodePiPluginsResult {
  return {
    plugins: [],
    configs: [],
    updates: [],
    ...overrides,
  } as unknown as ZCodePiPluginsResult;
}

describe("Pi plugin update snapshot", () => {
  it("keeps the newer result when a late snapshot arrives for the same workspace", () => {
    const { apply } = usePiPluginUpdateStore.getState();
    apply("/workspace", [update("a")], 20);
    apply("/workspace", [update("b")], 10);
    expect(usePiPluginUpdateStore.getState().updates.map((item) => item.id)).toEqual(["a"]);
    expect(usePiPluginUpdateStore.getState().checkedAt).toBe(20);
  });

  it("drops the previous workspace's updates when the key changes", () => {
    const { apply } = usePiPluginUpdateStore.getState();
    apply("/workspace", [update("a")], 20);
    apply("/other-workspace", [update("b")], 20);
    expect(usePiPluginUpdateStore.getState().workspaceKey).toBe("/other-workspace");
    expect(usePiPluginUpdateStore.getState().updates.map((item) => item.id)).toEqual(["b"]);
  });
});

describe("applyPiPluginsResult", () => {
  it("clears the just-updated entry from the update snapshot", () => {
    usePiPluginUpdateStore.getState().apply("/workspace", [update("a"), update("b")], 30);
    applyPiPluginsResult(
      "/workspace",
      emptyResult({ updates: [update("a"), update("b")] }),
      { plugins: () => {}, configs: () => {} },
      "a",
    );
    expect(usePiPluginUpdateStore.getState().updates.map((item) => item.id)).toEqual(["b"]);
  });

  it("does not inherit another workspace's update snapshot", () => {
    usePiPluginUpdateStore.getState().apply("/other-workspace", [update("a")], 30);
    applyPiPluginsResult("/workspace", emptyResult(), {
      plugins: () => {},
      configs: () => {},
    });
    expect(usePiPluginUpdateStore.getState().workspaceKey).toBe("/workspace");
    expect(usePiPluginUpdateStore.getState().updates).toEqual([]);
  });
});

describe("PiPluginsSection reload hint", () => {
  it.each(["user", "project"] as const)(
    "keeps the existing-session hint visible outside the installed panel (%s)",
    (scope) => {
      const html = renderToStaticMarkup(
        <ZCodeIntlProvider>
          <PiPluginsSection
            workspacePath="/workspace"
            scope={scope}
            searchQuery=""
            renderInventory={({ notice }) => notice}
          />
        </ZCodeIntlProvider>,
      );
      expect(html).toContain(zhCN["settings.plugins.pi.reloadHint"]);
      expect(html).toContain("text-ui-sm text-foreground-subtle");
    },
  );
  it("does not report loading when rpcReady is false", () => {
    const html = renderToStaticMarkup(
      <ZCodeIntlProvider>
        <PiPluginsSection
          workspacePath="/workspace"
          scope="user"
          searchQuery=""
          renderInventory={({ loading }) => <span>{String(loading)}</span>}
        />
      </ZCodeIntlProvider>,
    );
    expect(html).toContain("<span>false</span>");
  });

  it("explains all four mutation types in both languages", () => {
    expect(zhCN["settings.plugins.pi.reloadHint"]).toContain("安装、卸载、更新或启停");
    expect(enUS["settings.plugins.pi.reloadHint"]).toContain(
      "installing, removing, updating, or enabling/disabling",
    );
    expect(enUS["settings.plugins.pi.reloadHint"]).toContain("existing sessions");
  });
});
