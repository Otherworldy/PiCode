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

describe("marketplace source toggles", () => {
  it("reads source states from the new read method", async () => {
    const current = service("market");
    const getPluginsOverviewWithSources = vi.fn(async () => ({
      ...overview("market"),
      marketplaceSources: [{ enabled: false, id: "market" }],
    }));
    await open(
      { ...current.api, getPluginsOverviewWithSources } as unknown as IPluginManagementService,
      "attachment-A",
    );
    expect(getPluginsOverviewWithSources).toHaveBeenCalledTimes(1);
    expect(current.getPluginsOverview).not.toHaveBeenCalled();
    expect(store.getState().marketplaceSources).toEqual([{ enabled: false, id: "market" }]);
  });

  it("falls back to the legacy read only when the method is missing", async () => {
    const current = service("market");
    const getPluginsOverviewWithSources = vi.fn(async () => {
      throw Object.assign(new Error("Method not found: getPluginsOverviewWithSources"), {
        code: -32601,
      });
    });
    await open(
      { ...current.api, getPluginsOverviewWithSources } as unknown as IPluginManagementService,
      "attachment-A",
    );
    expect(current.getPluginsOverview).toHaveBeenCalledTimes(1);
    // null = 对端不支持来源状态，界面隐藏开关。
    expect(store.getState().marketplaceSources).toBeNull();
    expect(store.getState().marketplaces).toEqual([source("market")]);
  });

  it("keeps the loaded catalog when a source-state read fails for a real reason", async () => {
    const current = service("market");
    const getPluginsOverviewWithSources = vi.fn(async () => ({
      ...overview("market"),
      marketplaceSources: [{ enabled: true, id: "market" }],
    }));
    const api = {
      ...current.api,
      getPluginsOverviewWithSources,
    } as unknown as IPluginManagementService;
    await open(api, "attachment-A");
    getPluginsOverviewWithSources.mockRejectedValueOnce(new Error("read timeout"));
    await store.getState().refresh(api);
    expect(current.getPluginsOverview).not.toHaveBeenCalled();
    expect(store.getState().marketplaces).toEqual([source("market")]);
    expect(store.getState().marketplaceSources).toEqual([{ enabled: true, id: "market" }]);
    // overview 失败仍标记来源存在性未知（沿用既有语义），但已显示的目录与开关状态保留。
    expect(store.getState().marketplaceAvailabilityKnown).toBe(false);
  });

  it("writes the explicit target value and re-reads instead of trusting optimism", async () => {
    const current = service("market");
    const setMarketplaceSourceEnabled = vi.fn(async () => ({
      marketplace: { enabled: false, id: "market" },
    }));
    const getPluginsOverviewWithSources = vi
      .fn()
      .mockResolvedValueOnce({
        ...overview("market"),
        marketplaceSources: [{ enabled: true, id: "market" }],
      })
      .mockResolvedValueOnce({
        ...overview("market"),
        marketplaceSources: [{ enabled: false, id: "market" }],
      });
    const api = {
      ...current.api,
      getPluginsOverviewWithSources,
      setMarketplaceSourceEnabled,
    } as unknown as IPluginManagementService;
    await open(api, "attachment-A");
    expect(await store.getState().setSourceEnabled("market", false, api)).toBe(true);
    expect(setMarketplaceSourceEnabled).toHaveBeenCalledWith(
      expect.objectContaining({ enabled: false, marketplace: "market", workspacePath: "/workspace" }),
    );
    expect(store.getState().marketplaceSources).toEqual([{ enabled: false, id: "market" }]);
  });
});

describe("marketplace source read resilience", () => {
  it("keeps the catalog and confirmed source states across consecutive failures", async () => {
    const current = service("market");
    const getPluginsOverviewWithSources = vi.fn(async () => ({
      ...overview("market"),
      marketplaceSources: [{ enabled: false, id: "market" }],
    }));
    const api = {
      ...current.api,
      getPluginsOverviewWithSources,
    } as unknown as IPluginManagementService;
    await open(api, "attachment-A");
    getPluginsOverviewWithSources.mockRejectedValue(new Error("read timeout"));
    await store.getState().refresh(api);
    await store.getState().refresh(api);
    // 连续失败不得把已确认的目录与开关状态清空或复位。
    expect(store.getState().marketplaces).toEqual([source("market")]);
    expect(store.getState().marketplaceSources).toEqual([{ enabled: false, id: "market" }]);
    expect(store.getState().error).toContain("read timeout");
  });

  it("drops source states when the binding moves to another target", async () => {
    const first = service("first");
    const getPluginsOverviewWithSources = vi.fn(async () => ({
      ...overview("first"),
      marketplaceSources: [{ enabled: true, id: "first" }],
    }));
    await open(
      { ...first.api, getPluginsOverviewWithSources } as unknown as IPluginManagementService,
      "attachment-A",
    );
    expect(store.getState().marketplaceSources).toEqual([{ enabled: true, id: "first" }]);
    const second = service("second");
    await open(second.api, "attachment-B");
    expect(store.getState().marketplaceSources).toBeNull();
    expect(store.getState().marketplaces).toEqual([source("second")]);
  });
});

describe("marketplace source read failure semantics", () => {
  it("surfaces the original failure when the fallback list read also fails", async () => {
    const current = service("market");
    const getPluginsOverviewWithSources = vi.fn(async () => {
      throw new Error("overview unavailable");
    });
    // 首轮读取里 overview 先失败：list 的失败要晚于它，才能验证呈现的是首次原因。
    const listPlugins = vi
      .fn<IPluginManagementService["listPlugins"]>()
      .mockResolvedValueOnce({ plugins: [], diagnostics: [] })
      .mockImplementation(async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        throw new Error("list unavailable");
      });
    const api = {
      ...current.api,
      getPluginsOverviewWithSources,
      listPlugins,
    } as unknown as IPluginManagementService;
    await open(api, "attachment-A");
    await store.getState().refresh(api);
    // 首次失败原因才是这次读取的原因；回退失败只是次生错误。
    expect(store.getState().error).toContain("overview unavailable");
    expect(store.getState().marketplaceSources).toBeNull();
  });

  it("discards a late automatic refresh that resolves after a toggle commits", async () => {
    const current = service("market");
    const getPluginsOverviewWithSources = vi
      .fn()
      // 首次加载：来源开启。
      .mockResolvedValueOnce({
        ...overview("market"),
        marketplaceSources: [{ enabled: true, id: "market" }],
      })
      // 开关提交后的重读：已关闭。
      .mockResolvedValueOnce({
        ...overview("market"),
        marketplaceSources: [{ enabled: false, id: "market" }],
      })
      // 静默刷新自己的读取：仍是切换前的旧快照，写回去就会把开关覆盖成开启。
      .mockResolvedValue({
        ...overview("market"),
        marketplaceSources: [{ enabled: true, id: "market" }],
      });
    const setMarketplaceSourceEnabled = vi.fn(async () => ({
      marketplace: { enabled: false, id: "market" },
    }));
    let releaseRefresh: (() => void) | undefined;
    const updatePluginMarketplace = vi.fn(
      () =>
        new Promise((resolve) => {
          releaseRefresh = () => resolve({ diagnostics: [] });
        }),
    );
    const api = {
      ...current.api,
      getPluginsOverviewWithSources,
      setMarketplaceSourceEnabled,
      updatePluginMarketplace,
    } as unknown as IPluginManagementService;
    await open(api, "attachment-A");
    const pending = store.getState().autoRefreshMarketplace("market", api);
    await Promise.resolve();
    // 静默刷新在途时用户提交开关：读取代次推进，旧结果必须被丢弃。
    expect(await store.getState().setSourceEnabled("market", false, api)).toBe(true);
    releaseRefresh?.();
    expect(await pending).toBe(false);
    expect(store.getState().marketplaceSources).toEqual([{ enabled: false, id: "market" }]);
    expect(store.getState().error).toBeNull();
  });

  it("does not resurrect the previous target's catalog when the new target read fails", async () => {
    const first = service("first");
    const getPluginsOverviewWithSources = vi.fn(async () => ({
      ...overview("first"),
      marketplaceSources: [{ enabled: true, id: "first" }],
    }));
    await open(
      { ...first.api, getPluginsOverviewWithSources } as unknown as IPluginManagementService,
      "attachment-A",
    );
    expect(store.getState().marketplaces).toEqual([source("first")]);
    const second = service("second");
    const secondApi = {
      ...second.api,
      getPluginsOverviewWithSources: vi.fn(async () => {
        throw new Error("target B unavailable");
      }),
      listPlugins: vi.fn(async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        throw new Error("target B list unavailable");
      }),
    } as unknown as IPluginManagementService;
    await open(secondApi, "attachment-B");
    expect(store.getState().marketplaces).toEqual([]);
    expect(store.getState().marketplaceSources).toBeNull();
    expect(store.getState().error).toContain("target B unavailable");
  });
});
