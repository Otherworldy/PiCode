import assert from "node:assert/strict";
import { test } from "node:test";
import { projectNativePluginModelCatalog } from "./native-plugin-model-catalog.js";

test("publishes a sorted bounded catalog without provider internals or defaults", () => {
  const fixture = {
    defaultModel: "default-private",
    models: Array.from({ length: 104 }, (_, i) => ({
      providerId: "fixture",
      modelId: `fixture-${String(i).padStart(3, "0")}`,
      name: "Example",
      contextWindow: 32_768,
      thoughtLevels: ["high", "high"],
      baseUrl: "https://fixture.invalid",
      apiKey: "DO_NOT_PROJECT",
    })).reverse(),
  };
  const projected = projectNativePluginModelCatalog(fixture);
  assert.equal(projected.models.length, 100);
  assert.equal(projected.truncated, true);
  assert.deepEqual(projected.models[0], {
    providerId: "fixture", modelId: "fixture-000", name: "Example", contextWindow: 32_768, thoughtLevels: ["high"],
  });
  assert.equal(Object.hasOwn(projected, "defaultModel"), false);
});
