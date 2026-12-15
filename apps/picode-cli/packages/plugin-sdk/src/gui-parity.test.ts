import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  definePluginGui,
  type DefinePluginGuiSurfaceInput,
  validatePluginManifest,
} from "./index.js";

const dialog = {
  id: "configure", slot: "app.dialog", scope: "workspace", runner: "ui/dialog.mjs",
  initialStateActionId: "load",
  actions: [
    { id: "load", title: "Load", access: "read", requires: [] },
    { id: "save", title: "Save", access: "write", requires: [] },
  ],
  view: { type: "button", title: "Save", action: "save" },
} satisfies DefinePluginGuiSurfaceInput;
const menu = {
  id: "model", slot: "session.composer.modelMenu", scope: "workspace",
  targetSurfaceId: "configure", confirmActionId: "save",
  configuredModel: {
    providerId: "example", modelId: "example/model", displayName: "Review",
    displayNameI18n: { "zh-CN": "评审", "en-US": "Review" },
  },
  view: { type: "text", text: "Choose" },
} satisfies DefinePluginGuiSurfaceInput;
const panel = {
  id: "context", slot: "workspace.sidePane.tab", scope: "session",
  runner: "ui/panel.mjs", hostSessionContext: true,
  view: { type: "text", text: "Session" },
} satisfies DefinePluginGuiSurfaceInput;

function parseJson(surfaces: DefinePluginGuiSurfaceInput[]) {
  return validatePluginManifest({
    contributions: {
      schemaVersion: 1,
      entries: surfaces.map((surface) => ({ ...surface, kind: "ui", version: 1, renderer: "native" })),
    },
  });
}

describe("typed GUI declarations and manifest JSON", () => {
  it("preserves the same model, dialog and session context declarations", () => {
    const surfaces = [dialog, menu, panel];
    const expected = parseJson(surfaces);
    assert.deepEqual(expected.issues, []);
    assert.equal(expected.contributions.length, surfaces.length);
    assert.deepEqual(validatePluginManifest(definePluginGui({ surfaces })), expected);
  });

  it("supports configured popup entries in typed declarations and JSON", () => {
    const surfaces = [dialog, { ...menu, slot: "session.composer.modelPopup" } as const];
    const expected = parseJson(surfaces);
    assert.deepEqual(expected.issues, []);
    assert.equal(expected.contributions.length, 2);
    assert.deepEqual(validatePluginManifest(definePluginGui({ surfaces })), expected);
  });

  const cases: [string, DefinePluginGuiSurfaceInput[]][] = [
    ["initialStateActionId", [{ ...dialog, initialStateActionId: "missing" }]],
    ["initialStateActionId", [{ ...dialog, initialStateActionId: "" }]],
    ["confirmActionId", [dialog, { ...menu, confirmActionId: undefined }]],
    ["hostSessionContext", [{ ...panel, scope: "workspace" }]],
  ];
  for (const [field, surfaces] of cases) {
    it(`rejects invalid ${field} with the parser's diagnostic`, () => {
      const expected = parseJson(surfaces).issues.find((issue) =>
        issue.severity === "error" && issue.message.includes(field));
      assert.ok(expected);
      assert.throws(() => definePluginGui({ surfaces }), (error: Error) =>
        error.message.includes(expected.message));
    });
  }
});
