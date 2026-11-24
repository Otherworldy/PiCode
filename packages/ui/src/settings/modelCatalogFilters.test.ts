import { describe, expect, it } from "vitest";
import {
  filterCatalogList,
  normalizeCatalogQuery,
  projectCatalogProviders,
} from "./modelCatalogFilters.js";

const model = (id: string) => ({
  id,
  name: id,
  contextWindow: 1000,
  maxTokens: 100,
  reasoning: false,
  thinkingLevels: [],
  input: ["text" as const],
  api: "openai-chat",
});
const configured = {
  id: "custom",
  name: "Configured name",
  baseUrl: "https://configured.invalid",
  api: "openai-chat",
  hasApiKey: true,
  models: [model("shared")],
};

const providers = [
  { id: "kimi", name: "Kimi For Coding", api: "openai-chat" },
  { id: "gemini", name: "Google Antigravity", api: "gemini" },
];

describe("model catalog filtering", () => {
  it("combines runtime models with configured providers without losing configuration ownership", () => {
    const result = projectCatalogProviders(
      [configured],
      [
        {
          providerId: "custom",
          providerName: "Runtime name",
          providerApi: "other",
          model: model("shared"),
        },
        {
          providerId: "custom",
          providerName: "Runtime name",
          providerApi: "other",
          model: model("runtime-only"),
        },
        { providerId: "xai", providerName: "xAI", providerApi: "xai", model: model("grok") },
      ],
    );
    expect(result).toHaveLength(2);
    expect(result[0]).toMatchObject({
      name: "Configured name",
      configured,
      models: [model("shared"), model("runtime-only")],
    });
    expect(result[1]).toMatchObject({
      id: "xai",
      name: "xAI",
      baseUrl: "",
      models: [model("grok")],
    });
    expect(result[1]?.configured).toBeUndefined();
    expect(projectCatalogProviders([configured], []).map(({ id }) => id)).toEqual(["custom"]);
  });
  it("normalizes surrounding whitespace and case", () => {
    expect(normalizeCatalogQuery("  KiMi ")).toBe("kimi");
  });

  it("returns every item for an empty query without sharing the input array", () => {
    const filtered = filterCatalogList(providers, "   ", (provider) => [provider.name]);
    expect(filtered).toEqual(providers);
    expect(filtered).not.toBe(providers);
  });

  it("matches any described field and skips missing ones", () => {
    const describeProvider = (provider: (typeof providers)[number]) => [
      provider.name,
      provider.api,
      undefined,
    ];
    expect(filterCatalogList(providers, "gemini", describeProvider)).toEqual([providers[1]]);
    expect(filterCatalogList(providers, "kimi", describeProvider)).toEqual([providers[0]]);
    expect(filterCatalogList(providers, "anthropic", describeProvider)).toEqual([]);
  });
});
