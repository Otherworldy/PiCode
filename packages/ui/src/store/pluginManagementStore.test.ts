import type { IPluginManagementService } from "@picode/services";
import type {
  ZCodeInstalledPluginSummary,
  ZCodePluginsDescribeResult,
  ZCodePluginsOverviewResult,
} from "@picode/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { usePluginManagementStore as store } from "./pluginManagementStore.js";

const workspace = { workspacePath: "/workspace", workspaceIdentity: "remote-workspace" };
const source = (id: string) => ({ id, name: id, source: {}, pluginCount: 1 });
const installed = (id: string, version: string, enabled = true): ZCodeInstalledPluginSummary => ({
  id,
  name: id,
  marketplace: "official",
  enabled,
  scope: "user",
  version,
});
const overview = (
  id: string,
  installedPlugins: ZCodeInstalledPluginSummary[] = [],
): ZCodePluginsOverviewResult => ({
  marketplaces: [source(id)],
  availablePlugins: [],
  installedPlugins,
  restorableBuiltins: [],
  diagnostics: [],
  capability: { supported: true },
});

function service(id: string) {
  const getPluginsOverview = vi.fn(async () => overview(id));
  const addPluginMarketplace = vi.fn(async () => {
    throw new Error("Invalid marketplace");
  });
  const updatePluginMarketplace = vi.fn<IPluginManagementService["updatePluginMarketplace"]>(
    async () => ({ diagnostics: [] }) as never,
  );
  const describePlugin = vi.fn(async () => ({ components: [] }) as ZCodePluginsDescribeResult);
  const updatePlugin = vi.fn(async () => ({ diagnostics: [] }) as never);
  const uninstallPlugin = vi.fn<IPluginManagementService["uninstallPlugin"]>(async () => ({
    diagnostics: [],
  }));
  const setPluginEnabled = vi.fn(async () => ({ plugin: {}, enabled: false }) as never);
  const api = {
    getPluginsOverview,
    addPluginMarketplace,
    updatePluginMarketplace,
    describePlugin,
    updatePlugin,
    uninstallPlugin,
    setPluginEnabled,
    listPlugins: vi.fn(async () => ({ plugins: [], diagnostics: [] })),
  } as unknown as IPluginManagementService;
  return {
    api,
    getPluginsOverview,
    addPluginMarketplace,
    updatePluginMarketplace,
    describePlugin,
    updatePlugin,
    uninstallPlugin,
    setPluginEnabled,
  };
}

const open = (pluginService: IPluginManagementService, remoteSessionId: string) =>
  store
    .getState()
    .initialize({ localDesktopHost: false, ...workspace, pluginService, remoteSessionId, configScope: "user" });

beforeEach(() => store.setState(store.getInitialState(), true));

describe("plugin capability grant boundary", () => {
  it("keeps the local Desktop flag with the target binding", async () => {
    const { api } = service("host");
    // 成形状授权只在本机 Desktop 目标上存在：标志跟着目标绑定，切换目标会重算。
    await store.getState().initialize({
      localDesktopHost: true,
      ...workspace,
      pluginService: api,
      configScope: "user",
    });
    expect(store.getState().localDesktopHost).toBe(true);
    await store.getState().initialize({
      localDesktopHost: false,
      ...workspace,
      pluginService: api,
      remoteSessionId: "attachment-B",
      configScope: "user",
    });
    expect(store.getState().localDesktopHost).toBe(false);
    // 缺省失败关闭：没有明确声明的调用方拿不到成形状授权入口。
    await store.setState(store.getInitialState(), true);
    await store.getState().initialize({ ...workspace, pluginService: api, configScope: "user" });
    expect(store.getState().localDesktopHost).toBe(false);
  });
});

describe("plugin inventory Host ownership", () => {
  it("rejects a late overview after the same workspace attaches to another Host", async () => {
    const old = service("old");
    const next = service("next");
    const pending = Promise.withResolvers<ZCodePluginsOverviewResult>();
    old.getPluginsOverview.mockReturnValueOnce(pending.promise);
    const first = open(old.api, "attachment-A");
    const second = open(next.api, "attachment-B");
    pending.resolve(overview("old"));
    await Promise.all([first, second]);
    expect(next.getPluginsOverview).toHaveBeenCalledOnce();
    expect(store.getState().marketplaces).toEqual([source("next")]);
  });

  it("rejects a late overview when a service is replaced without a new attachment id", async () => {
    const old = service("old");
    const next = service("next");
    const pending = Promise.withResolvers<ZCodePluginsOverviewResult>();
    old.getPluginsOverview.mockReturnValueOnce(pending.promise);
    const stale = open(old.api, "attachment-A");
    await open(next.api, "attachment-A");
    pending.resolve(overview("old"));
    await stale;
    expect(store.getState().marketplaces).toEqual([source("next")]);
  });

  it("rejects a late overview after rebinding back to the same attachment", async () => {
    const first = service("first");
    const other = service("other");
    const pending = Promise.withResolvers<ZCodePluginsOverviewResult>();
    first.getPluginsOverview.mockReturnValueOnce(pending.promise);
    const stale = open(first.api, "attachment-A");
    await open(other.api, "attachment-B");
    await open(first.api, "attachment-A");
    expect(store.getState().remoteSessionId).toBe("attachment-A");
    expect(store.getState().marketplaces).toEqual([source("first")]);
    pending.resolve(overview("stale"));
    await stale;
    expect(store.getState().marketplaces).toEqual([source("first")]);
  });

  it("preserves the current market list after a source is rejected", async () => {
    const current = service("current");
    await open(current.api, "attachment-A");
    expect(await store.getState().addMarketplace("invalid", current.api)).toBe(false);
    expect(store.getState().marketplaces).toEqual([source("current")]);
    expect(store.getState().error).toMatch(/Invalid marketplace/);
    expect(store.getState().operationId).toBeNull();
  });

  it("does not answer a successful mutation with an overview started before it committed", async () => {
    const current = service("new");
    await open(current.api, "attachment-A");
    const pending = Promise.withResolvers<ZCodePluginsOverviewResult>();
    current.getPluginsOverview.mockReturnValueOnce(pending.promise);
    current.addPluginMarketplace.mockImplementationOnce(async () => ({}) as never);
    const earlier = store.getState().refresh(current.api);
    const added = store.getState().addMarketplace("new", current.api);
    await vi.waitFor(() => expect(current.getPluginsOverview).toHaveBeenCalledTimes(3));
    pending.resolve(overview("old"));
    expect(await added).toBe(true);
    await earlier;
    expect(store.getState().marketplaces).toEqual([source("new")]);
  });

  it("rejects writes from a service binding that is no longer current", async () => {
    const old = service("old");
    const next = service("next");
    await open(old.api, "attachment-A");
    await open(next.api, "attachment-B");
    expect(await store.getState().addMarketplace("new", old.api)).toBe(false);
    expect(old.addPluginMarketplace).not.toHaveBeenCalled();
    expect(store.getState().marketplaces).toEqual([source("next")]);
  });

  it("drops a late describe instead of caching it under the new target", async () => {
    const old = service("old");
    const next = service("next");
    const pending = Promise.withResolvers<ZCodePluginsDescribeResult>();
    old.describePlugin.mockReturnValueOnce(pending.promise);
    await open(old.api, "attachment-A");
    const describing = store.getState().describePlugin("p1", "p1", "market", old.api);
    await open(next.api, "attachment-B");
    pending.resolve({ components: [] });
    await describing;
    expect(store.getState().describeCache.p1).toBeUndefined();
  });

  it("forces a fresh read after an update ack so version changes reach the inventory", async () => {
    const current = service("market");
    current.getPluginsOverview.mockReturnValue(
      Promise.resolve(overview("market", [installed("p1", "1.0.0")])),
    );
    await open(current.api, "attachment-A");
    const staleRead = Promise.withResolvers<ZCodePluginsOverviewResult>();
    current.getPluginsOverview.mockReturnValueOnce(staleRead.promise);
    const earlier = store.getState().refresh(current.api);
    current.getPluginsOverview.mockReturnValueOnce(
      Promise.resolve(overview("market", [installed("p1", "2.0.0")])),
    );
    await store.getState().updatePlugin("p1", current.api);
    staleRead.resolve(overview("market", [installed("p1", "1.0.0")]));
    await earlier;
    expect(store.getState().installedPlugins.map((plugin) => plugin.version)).toEqual(["2.0.0"]);
  });

  it("surfaces an uninstall diagnostic as a failed operation rather than a successful write", async () => {
    const current = service("market");
    current.uninstallPlugin.mockResolvedValueOnce({
      diagnostics: [
        { code: "plugin_not_installed", message: "Plugin is not installed", severity: "error" },
      ],
    });
    await open(current.api, "attachment-A");
    expect(await store.getState().uninstallPlugin("p1", current.api)).toBe(false);
    expect(store.getState().error).toBe("Plugin is not installed");
    expect(current.getPluginsOverview).toHaveBeenCalledOnce();
  });

  it("forces a fresh read after a successful enable ack", async () => {
    const current = service("market");
    current.getPluginsOverview.mockReturnValue(
      Promise.resolve(overview("market", [installed("p1", "1.0.0")])),
    );
    await open(current.api, "attachment-A");
    const staleRead = Promise.withResolvers<ZCodePluginsOverviewResult>();
    current.getPluginsOverview.mockReturnValueOnce(staleRead.promise);
    const earlier = store.getState().refresh(current.api);
    current.getPluginsOverview.mockReturnValueOnce(
      Promise.resolve(overview("market", [installed("p1", "1.0.0", false)])),
    );
    expect(await store.getState().setEnabled("p1", false, current.api)).toBe(true);
    staleRead.resolve(overview("market", [installed("p1", "1.0.0")]));
    await earlier;
    expect(store.getState().installedPlugins.map((plugin) => plugin.enabled)).toEqual([false]);
    expect(current.getPluginsOverview).toHaveBeenCalledTimes(3);
  });

  it("autoRefreshMarketplace stays silent on failure and never clobbers visible error or operationId", async () => {
    const current = service("picode-plugins-official");
    await open(current.api, "attachment-A");
    current.updatePluginMarketplace.mockResolvedValueOnce({
      diagnostics: [{ code: "network_error", message: "offline", severity: "error" }],
    } as never);
    const ok = await store.getState().autoRefreshMarketplace("picode-plugins-official", current.api);
    expect(ok).toBe(false);
    expect(store.getState().error).toBeNull();
    expect(store.getState().operationId).toBeNull();
    // 失败时不再额外重拉 overview，避免触发 list fallback 写入可见错误。
    expect(current.getPluginsOverview).toHaveBeenCalledOnce();
  });

  it("autoRefreshMarketplace updates inventory without advancing readGeneration or cancelling concurrent describePlugin", async () => {
    const current = service("picode-plugins-official");
    await open(current.api, "attachment-A");
    const describeGate = Promise.withResolvers<ZCodePluginsDescribeResult>();
    current.describePlugin.mockReturnValueOnce(describeGate.promise);
    const readGenBefore = store.getState().readGeneration;

    const describePromise = store
      .getState()
      .describePlugin("picode-plan@picode-plugins-official", "picode-plan", "picode-plugins-official", current.api);
    const refreshed = await store
      .getState()
      .autoRefreshMarketplace("picode-plugins-official", current.api);
    expect(refreshed).toBe(true);
    expect(store.getState().readGeneration).toBe(readGenBefore);

    describeGate.resolve({ components: [] } as ZCodePluginsDescribeResult);
    await describePromise;
    expect(store.getState().describeCache["picode-plan@picode-plugins-official"]?.status).toBe(
      "loaded",
    );
  });

  it("autoRefreshMarketplace discards late updates after Host context changes", async () => {
    const hostA = service("picode-plugins-official");
    const hostB = service("other-market");
    await open(hostA.api, "attachment-A");
    const refreshGate = Promise.withResolvers<{ diagnostics: [] }>();
    hostA.updatePluginMarketplace.mockReturnValueOnce(refreshGate.promise as never);

    const pending = store.getState().autoRefreshMarketplace("picode-plugins-official", hostA.api);
    await open(hostB.api, "attachment-B");
    refreshGate.resolve({ diagnostics: [] });
    expect(await pending).toBe(false);
    expect(store.getState().marketplaces.map((m) => m.id)).toEqual(["other-market"]);
  });
});
