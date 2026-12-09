import assert from "node:assert/strict";
import { test } from "node:test";
import type { PluginUiContribution } from "@picode/contracts";
import { resolveSurfaceEntry } from "./native-plugin-runtime-contract.js";

const contribution: PluginUiContribution = {
  id: "app-page",
  kind: "ui",
  version: 1,
  required: true,
  slot: "app.dialog",
  scope: "app",
  actions: [],
  capabilities: [],
  subscriptions: [],
  primary: { renderer: "native", view: { type: "text", text: "Native" } },
  fallback: { renderer: "page", page: { entry: "ui/index.html" } },
};

test("does not resolve an unselected page fallback for a supported native declaration", () => {
  assert.equal(resolveSurfaceEntry([contribution], contribution.id), undefined);
});

test("resolves a selected page fallback when the primary version is unsupported", () => {
  assert.equal(
    resolveSurfaceEntry([{ ...contribution, version: 2 }], contribution.id),
    "ui/index.html",
  );
});

test("does not resolve page resources for a slot that only supports native UI", () => {
  assert.equal(
    resolveSurfaceEntry([{ ...contribution, slot: "app.navigation", version: 2 }], contribution.id),
    undefined,
  );
});
