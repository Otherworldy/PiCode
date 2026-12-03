import assert from "node:assert/strict";
import { it } from "node:test";
import { isPluginUiModelMenuSelection, type PluginUiModelMenuSelection } from "./model-menu.js";

it("accepts complete model IDs and ignores extra action data", () => {
  const result = {
    kind: "selectModel",
    providerId: "fixture/provider",
    modelId: "lab/model$beta",
    details: "fixture metadata",
  } as const;
  const selection: PluginUiModelMenuSelection = result;
  assert.equal(isPluginUiModelMenuSelection(selection), true);
  assert.equal(isPluginUiModelMenuSelection({ ...result, kind: "unknown" }), false);
  assert.equal(isPluginUiModelMenuSelection({ ...result, providerId: null }), false);
  assert.equal(isPluginUiModelMenuSelection({ ...result, modelId: " " }), false);
});
