import type { ZCodePluginsOverviewResult } from "@picode/shared";
import { describe, expect, it, vi } from "vitest";
import { createPluginManagementService } from "./pluginManagementService.js";

const overview = (): ZCodePluginsOverviewResult => ({
  marketplaces: [{ id: "official", name: "official", source: {}, pluginCount: 1 }],
  availablePlugins: [],
  installedPlugins: [],
  restorableBuiltins: [],
  diagnostics: [],
  capability: { supported: true },
});

function service() {
  const getPluginsOverview = vi.fn(async () => overview());
  const getPluginsOverviewWithSources = vi.fn(async () => ({
    ...overview(),
    marketplaceSources: [{ enabled: false, id: "official" }],
  }));
  const setMarketplaceSourceEnabled = vi.fn(async () => ({
    marketplace: { enabled: false, id: "official" },
  }));
  const api = createPluginManagementService({
    zcodeAgentService: {
      getPluginsOverview,
      getPluginsOverviewWithSources,
      setMarketplaceSourceEnabled,
    } as never,
  });
  return { api, getPluginsOverview, getPluginsOverviewWithSources, setMarketplaceSourceEnabled };
}

const params = { workspacePath: "/workspace" } as never;

describe("source-state wire compatibility", () => {
  it("returns the strict new payload with source states", async () => {
    const { api, getPluginsOverview } = service();
    const result = await api.getPluginsOverviewWithSources(params);
    expect(result.marketplaceSources).toEqual([{ enabled: false, id: "official" }]);
    expect(getPluginsOverview).not.toHaveBeenCalled();
  });

  it("downgrades to the legacy overview only when the agent reports the method is missing", async () => {
    const current = service();
    current.getPluginsOverviewWithSources.mockRejectedValue(
      Object.assign(new Error("Method not found: getPluginsOverviewWithSources"), { code: -32601 }),
    );
    const result = await current.api.getPluginsOverviewWithSources(params);
    // 旧 agent：退回旧读方法，结果里没有来源状态（界面据此隐藏开关）。
    expect(result).toEqual(overview());
    expect("marketplaceSources" in result).toBe(false);
    expect(current.getPluginsOverview).toHaveBeenCalledTimes(1);
  });

  it("propagates malformed new payloads and transport failures instead of downgrading", async () => {
    const malformed = service();
    // 新 Host 返回缺字段/形状错误的载荷：这是协议错误，不是“不支持”，不能被静默降级。
    malformed.getPluginsOverviewWithSources.mockRejectedValue(
      new Error("Invalid response: marketplaceSources Required"),
    );
    await expect(malformed.api.getPluginsOverviewWithSources(params)).rejects.toThrow(/Required/u);
    expect(malformed.getPluginsOverview).not.toHaveBeenCalled();

    // 文案长得像“方法不存在”但没有结构化 code 的传输错误同样不得降级。
    const textOnly = service();
    textOnly.getPluginsOverviewWithSources.mockRejectedValue(
      new Error("Method not found: getPluginsOverviewWithSources"),
    );
    await expect(textOnly.api.getPluginsOverviewWithSources(params)).rejects.toThrow(
      /Method not found/u,
    );
    expect(textOnly.getPluginsOverview).not.toHaveBeenCalled();
  });

  it("passes the explicit toggle straight through to the agent", async () => {
    const { api, setMarketplaceSourceEnabled } = service();
    await api.setMarketplaceSourceEnabled({
      enabled: false,
      marketplace: "official",
      workspacePath: "/workspace",
    } as never);
    expect(setMarketplaceSourceEnabled).toHaveBeenCalledWith(
      expect.objectContaining({ enabled: false, marketplace: "official" }),
    );
  });
});
