import { describe, expect, it } from "vitest";
import { ZCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID as official } from "@picode/shared";
import { buildStoreItems, canUpdatePluginItem } from "./pluginStoreListing.js";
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
});
