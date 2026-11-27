import { describe, expect, it } from "vitest";
import {
  PICODE_OFFICIAL_PLUGIN_MARKETPLACE_ID as picodeOfficial,
  ZCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID as official,
} from "@picode/shared";
import {
  buildStoreItems,
  canUpdatePluginItem,
  isPublicStoreMarketplaceId,
  resolveItemDescription,
  resolveItemDisplayName,
  sortMarketplaceSources,
  storeItemMatches,
} from "./pluginStoreListing.js";
const base = {
  marketplaces: [],
  marketplaceAvailabilityKnown: true,
  availablePlugins: [],
  installedPlugins: [],
  plugins: [],
  restorableBuiltins: [],
};

const personal = {
  id: "canvas@zcode-plugins-local",
  name: "canvas",
  marketplace: "zcode-plugins-local",
};
const builtin = {
  id: `sample@${official}`,
  name: "sample",
  marketplace: official,
  installed: false,
};

describe("PiCode managed inventory", () => {
  it("retains install records whose source and runtime metadata are missing", () => {
    const installed = {
      ...personal,
      enabled: false,
      scope: "user" as const,
      version: "1.0.0",
      updateStatus: "update-available" as const,
    };
    const [item] = buildStoreItems({ ...base, installedPlugins: [installed] });
    expect(item).toMatchObject({
      ...personal,
      installed: true,
      orphaned: true,
      installedMeta: installed,
    });
    expect(canUpdatePluginItem(item)).toBe(false);
    expect(
      buildStoreItems({
        ...base,
        marketplaceAvailabilityKnown: false,
        installedPlugins: [installed],
      })[0]?.orphaned,
    ).toBe(false);
  });

  it("keeps an official package and its restore projection as one item", () => {
    const items = buildStoreItems({
      ...base,
      availablePlugins: [builtin],
      restorableBuiltins: [builtin],
    });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ id: builtin.id, installed: false, restorable: true });
  });

  it("marks local imports as a source of their own, not a missing marketplace", () => {
    // 本地导入的 marketplace 是保留标识，不会出现在市场来源列表里：
    // 不能显示为「市场来源已缺失」，也不能按市场更新。
    const localImport = {
      id: "local-tool@picode-local",
      name: "local-tool",
      marketplace: "picode-local",
      enabled: true,
      scope: "user" as const,
      version: "1.0.0",
      updateStatus: "update-available" as const,
    };
    const [item] = buildStoreItems({ ...base, installedPlugins: [localImport] });
    expect(item).toMatchObject({ id: localImport.id, installed: true, orphaned: false });
    expect(canUpdatePluginItem(item)).toBe(false);
  });

  it("localizes local import displayNameI18n and descriptionI18n from runtime info", () => {
    const [item] = buildStoreItems({
      ...base,
      plugins: [
        {
          id: "picode-process@picode-local",
          name: "picode-process",
          displayName: "Background Processes",
          displayNameI18n: { "zh-CN": "后台进程" },
          description: "Manage background shell processes.",
          descriptionI18n: { "zh-CN": "管理后台命令进程。" },
          enabled: true,
          source: "cache",
          marketplace: "picode-local",
          skillRootCount: 0,
          commandRootCount: 0,
          mcpServerNames: [],
          rootPath: "/plugins/picode-process",
        },
      ],
    });
    expect(item).toBeDefined();
    expect(resolveItemDisplayName(item!, "zh-CN")).toBe("后台进程");
    expect(resolveItemDescription(item!, "zh-CN")).toBe("管理后台命令进程。");
    expect(resolveItemDisplayName(item!, "en-US")).toBe("Background Processes");
    expect(resolveItemDescription(item!, "en-US")).toBe("Manage background shell processes.");
    expect(storeItemMatches(item!, "后台", "zh-CN")).toBe(true);
  });

  it("treats picode-plugins-official as a public official marketplace ranked first", () => {
    expect(isPublicStoreMarketplaceId(picodeOfficial)).toBe(true);
    expect(isPublicStoreMarketplaceId(official)).toBe(true);

    const sorted = sortMarketplaceSources(
      [
        {
          id: "custom-team",
          name: "Custom Team",
          source: { source: "url", url: "https://example.test/marketplace.json" },
          lastUpdated: "2026-11-27T12:00:00.000Z",
          pluginCount: 3,
        },
        {
          id: official,
          name: official,
          source: {
            source: "url",
            url: "https://cdn-zcode.z.ai/zcode/official-plugin/marketplace.json",
          },
          pluginCount: 10,
        },
        {
          id: picodeOfficial,
          name: "PiCode Official Plugins",
          source: {
            source: "url",
            url: "https://raw.githubusercontent.com/Otherworldy/PiCode-Plugins/main/marketplace.json",
          },
          pluginCount: 5,
        },
      ],
      "zh-CN",
    );
    expect(sorted.map((item) => item.id)).toEqual([picodeOfficial, official, "custom-team"]);
  });
});
