import { describe, expect, it } from "vitest";
import {
  hasMethodNotFoundCode,
  isMethodNotFoundError,
  isMethodNotFoundFor,
} from "../protocol-errors.js";
import {
  zcodePluginsMarketplaceSetSourceEnabledResultSchema,
  zcodePluginsOverviewResultSchema,
  zcodePluginsOverviewWithSourcesResultSchema,
} from "./index.js";

const legacyOverview = {
  marketplaces: [
    { id: "official", name: "official", source: {}, pluginCount: 2 },
  ],
  availablePlugins: [],
  installedPlugins: [],
  restorableBuiltins: [],
  diagnostics: [],
  capability: { supported: true },
};

describe("marketplace source state wire compatibility", () => {
  it("keeps the legacy overview shape parseable", () => {
    expect(zcodePluginsOverviewResultSchema.parse(legacyOverview)).toEqual(legacyOverview);
    // 旧 schema 不接受新字段：正因如此来源状态只能走新增读方法。
    expect(
      zcodePluginsOverviewResultSchema.safeParse({
        ...legacyOverview,
        marketplaceSources: [{ enabled: true, id: "official" }],
      }).success,
    ).toBe(false);
  });

  it("distinguishes an unsupported host from an empty source list", () => {
    expect(
      zcodePluginsOverviewWithSourcesResultSchema.safeParse(legacyOverview).success,
    ).toBe(false);
    expect(
      zcodePluginsOverviewWithSourcesResultSchema.parse({
        ...legacyOverview,
        marketplaceSources: [],
      }).marketplaceSources,
    ).toEqual([]);
    expect(
      zcodePluginsOverviewWithSourcesResultSchema.parse({
        ...legacyOverview,
        marketplaceSources: [{ enabled: false, id: "official" }],
      }).marketplaceSources,
    ).toEqual([{ enabled: false, id: "official" }]);
  });

  it("keeps the toggle receipt minimal", () => {
    expect(
      zcodePluginsMarketplaceSetSourceEnabledResultSchema.parse({
        marketplace: { enabled: false, id: "official" },
      }),
    ).toEqual({ marketplace: { enabled: false, id: "official" } });
    expect(
      zcodePluginsMarketplaceSetSourceEnabledResultSchema.safeParse({
        marketplace: { enabled: false, id: "official" },
        overkill: true,
      }).success,
    ).toBe(false);
  });
});

describe("isMethodNotFoundError", () => {
  it("recognizes the structured code and the owned legacy message", () => {
    expect(isMethodNotFoundError(Object.assign(new Error("boom"), { code: -32601 }))).toBe(true);
    expect(isMethodNotFoundError(new Error("Method not found: getPluginsOverviewWithSources"))).toBe(
      true,
    );
  });

  it("rejects real failures so they are never treated as capability gaps", () => {
    expect(isMethodNotFoundError(new Error("read timeout"))).toBe(false);
    expect(isMethodNotFoundError(new Error("Method not found: "))).toBe(false);
    expect(isMethodNotFoundError(new Error("Method not found: a b"))).toBe(false);
    expect(isMethodNotFoundError(Object.assign(new Error("x"), { code: -32020 }))).toBe(false);
    expect(isMethodNotFoundError(null)).toBe(false);
    expect(isMethodNotFoundError("Method not found: x")).toBe(false);
  });

  it("only downgrades the exact method that is missing", () => {
    const legacy = new Error("Method not found: getPluginsOverviewWithSources");
    expect(isMethodNotFoundFor(legacy, "getPluginsOverviewWithSources")).toBe(true);
    expect(isMethodNotFoundFor(legacy, "setMarketplaceSourceEnabled")).toBe(false);
    expect(
      isMethodNotFoundFor(
        new Error("Method not found: someOtherMethod"),
        "getPluginsOverviewWithSources",
      ),
    ).toBe(false);
  });

  it("keeps the agent-side downgrade structural", () => {
    expect(hasMethodNotFoundCode(Object.assign(new Error("x"), { code: -32601 }))).toBe(true);
    // 只有文案没有 code：agent 层不得据此降级。
    expect(hasMethodNotFoundCode(new Error("Method not found: a"))).toBe(false);
    expect(hasMethodNotFoundCode(new Error("timeout"))).toBe(false);
  });
});
