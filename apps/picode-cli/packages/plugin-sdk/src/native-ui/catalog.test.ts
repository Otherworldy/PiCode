import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildPluginUiCatalog,
  PLUGIN_UI_APP_MODELS_COMPLETE_CAPABILITY,
  PLUGIN_UI_APP_MODELS_READ_CAPABILITY,
  PLUGIN_UI_CAPABILITY_IDS,
  PLUGIN_UI_CATALOG,
  PLUGIN_UI_CONTAINER_KINDS,
  PLUGIN_UI_CONTRACT_VERSION,
  PLUGIN_UI_EVENT_IDS,
  PLUGIN_UI_KIND,
  PLUGIN_UI_KIND_VERSION,
  PLUGIN_UI_PLATFORM_COPY_TEXT_CAPABILITY,
  PLUGIN_UI_PLATFORM_OPEN_WORKSPACE_FILE_CAPABILITY,
  PLUGIN_UI_PLATFORM_SELECT_FILE_CAPABILITY,
  PLUGIN_UI_PLUGIN_CONFIG_READ_CAPABILITY,
  PLUGIN_UI_PLUGIN_CONFIG_WRITE_CAPABILITY,
  PLUGIN_UI_PLUGIN_SETTINGS_READ_CAPABILITY,
  PLUGIN_UI_PLUGIN_SETTINGS_WRITE_CAPABILITY,
  PLUGIN_UI_PROJECTS_LIST_CAPABILITY,
  PLUGIN_UI_RENDERER_KINDS,
  PLUGIN_UI_SCOPE_KINDS,
  PLUGIN_UI_SESSION_HISTORY_CHANGED_EVENT,
  PLUGIN_UI_SESSION_PANEL_RUN_CAPABILITY,
  PLUGIN_UI_SLOT_IDS,
  PLUGIN_UI_WORKSPACE_AUTOMATIONS_READ_CAPABILITY,
  PLUGIN_UI_WORKSPACE_FILES_WRITE_CAPABILITY,
  getPluginUiCapability,
  getPluginUiEvent,
  getPluginUiSlot,
} from "./catalog.js";

const UNIFIED_SLOT_IDS = [
  // Panel (5)
  "app.mainView",
  "workspace.sidePane.tab",
  "workspace.bottomPane.tab",
  "app.dialog",
  "settings.tab",
  // Section (9)
  "session.capsule.section",
  "session.header",
  "session.tool.renderer",
  "session.inline",
  "session.interaction",
  "session.composer.above",
  "workspace.git.actions",
  "workspace.files.actions",
  "settings.section",
  // Action (16)
  "app.sidebar.nav",
  "app.commandPalette",
  "workspace.header.actions",
  "workspace.menu",
  "session.menu",
  "session.row.badge",
  "workspace.files.menu",
  "session.capsule.badge",
  "session.tool.actions",
  "session.message.actions",
  "session.selection.actions",
  "session.composer.toolbar",
  "session.composer.actionMenu",
  "session.composer.modelMenu",
  "session.composer.modelPopup",
  "session.composer.footer",
  // Mention (1)
  "session.composer.contextProvider",
];

describe("native plugin gui catalog", () => {
  it("publishes every unified mount point slot id exactly once", () => {
    assert.deepEqual([...PLUGIN_UI_SLOT_IDS], UNIFIED_SLOT_IDS);
    assert.equal(new Set(PLUGIN_UI_SLOT_IDS).size, UNIFIED_SLOT_IDS.length);
    for (const id of UNIFIED_SLOT_IDS) {
      const slot = getPluginUiSlot(id);
      assert.ok(slot, `missing slot ${id}`);
      assert.equal(slot.supported, true, `slot ${id} should be supported`);
      assert.ok(PLUGIN_UI_CONTAINER_KINDS.includes(slot.container));
    }
  });

  it("allows page renderer on all panel and section slots and rejects page on action/mention slots", () => {
    for (const slot of PLUGIN_UI_CATALOG.slots) {
      if (slot.container === "panel" || slot.container === "section") {
        assert.deepEqual(slot.renderers, ["native", "page"], slot.id);
      } else {
        assert.deepEqual(slot.renderers, ["native"], slot.id);
      }
      assert.ok(slot.scopes.length > 0);
      for (const scope of slot.scopes) assert.ok(PLUGIN_UI_SCOPE_KINDS.includes(scope));
      for (const renderer of slot.renderers) assert.ok(PLUGIN_UI_RENDERER_KINDS.includes(renderer));
    }
  });

  it("retires process-specific host capabilities", () => {
    assert.equal(getPluginUiCapability("process.stop"), undefined);
    assert.equal(getPluginUiCapability("process.output"), undefined);
    assert.equal(PLUGIN_UI_CAPABILITY_IDS.includes("process.stop"), false);
    assert.equal(PLUGIN_UI_CAPABILITY_IDS.includes("process.output"), false);
  });

  it("exposes catalog capabilities and events with contract metadata", () => {
    assert.equal(PLUGIN_UI_CATALOG.kind, PLUGIN_UI_KIND);
    assert.equal(PLUGIN_UI_CATALOG.kindVersion, PLUGIN_UI_KIND_VERSION);
    assert.equal(PLUGIN_UI_CATALOG.contractVersion, PLUGIN_UI_CONTRACT_VERSION);
    assert.deepEqual([...PLUGIN_UI_CAPABILITY_IDS], PLUGIN_UI_CATALOG.capabilities.map((e) => e.id));
    assert.deepEqual([...PLUGIN_UI_EVENT_IDS], PLUGIN_UI_CATALOG.events.map((e) => e.id));

    assert.equal(getPluginUiCapability(PLUGIN_UI_PROJECTS_LIST_CAPABILITY)?.supported, true);
    assert.equal(getPluginUiCapability(PLUGIN_UI_WORKSPACE_AUTOMATIONS_READ_CAPABILITY)?.access, "read");
    assert.equal(getPluginUiCapability(PLUGIN_UI_PLATFORM_COPY_TEXT_CAPABILITY)?.scope, "app");
    assert.equal(getPluginUiCapability(PLUGIN_UI_PLATFORM_SELECT_FILE_CAPABILITY)?.scope, "workspace");
    assert.equal(getPluginUiCapability(PLUGIN_UI_PLATFORM_OPEN_WORKSPACE_FILE_CAPABILITY)?.scope, "workspace");
    assert.equal(getPluginUiCapability(PLUGIN_UI_PLUGIN_SETTINGS_READ_CAPABILITY)?.supported, true);
    assert.equal(getPluginUiCapability(PLUGIN_UI_PLUGIN_SETTINGS_WRITE_CAPABILITY)?.supported, true);
    assert.equal(getPluginUiCapability(PLUGIN_UI_PLUGIN_CONFIG_READ_CAPABILITY)?.supported, true);
    assert.equal(getPluginUiCapability(PLUGIN_UI_PLUGIN_CONFIG_READ_CAPABILITY)?.scope, "workspace");
    assert.equal(getPluginUiCapability(PLUGIN_UI_PLUGIN_CONFIG_READ_CAPABILITY)?.access, "read");
    assert.equal(getPluginUiCapability(PLUGIN_UI_PLUGIN_CONFIG_WRITE_CAPABILITY)?.supported, true);
    assert.equal(getPluginUiCapability(PLUGIN_UI_PLUGIN_CONFIG_WRITE_CAPABILITY)?.scope, "workspace");
    assert.equal(getPluginUiCapability(PLUGIN_UI_PLUGIN_CONFIG_WRITE_CAPABILITY)?.access, "write");
    assert.equal(getPluginUiCapability(PLUGIN_UI_WORKSPACE_FILES_WRITE_CAPABILITY)?.supported, true);
    assert.equal(getPluginUiCapability(PLUGIN_UI_WORKSPACE_FILES_WRITE_CAPABILITY)?.scope, "workspace");
    assert.equal(getPluginUiCapability(PLUGIN_UI_WORKSPACE_FILES_WRITE_CAPABILITY)?.access, "write");
    assert.equal(getPluginUiCapability(PLUGIN_UI_APP_MODELS_READ_CAPABILITY)?.scope, "app");
    assert.equal(getPluginUiCapability(PLUGIN_UI_APP_MODELS_COMPLETE_CAPABILITY)?.supported, true);
    assert.equal(getPluginUiCapability(PLUGIN_UI_APP_MODELS_COMPLETE_CAPABILITY)?.scope, "workspace");
    assert.equal(getPluginUiCapability(PLUGIN_UI_APP_MODELS_COMPLETE_CAPABILITY)?.access, "write");
    assert.equal(getPluginUiCapability(PLUGIN_UI_SESSION_PANEL_RUN_CAPABILITY)?.supported, true);
    assert.equal(getPluginUiCapability("session.selection.read")?.supported, true);
    assert.equal(getPluginUiEvent(PLUGIN_UI_SESSION_HISTORY_CHANGED_EVENT)?.supported, true);
    assert.equal(getPluginUiEvent("workspace.changed")?.supported, true);
    assert.equal(getPluginUiEvent("workspace.automations.changed")?.supported, true);
    assert.equal(getPluginUiEvent("projects.changed")?.supported, true);
  });

  it("builds a fresh machine-readable catalog on each call", () => {
    const first = buildPluginUiCatalog();
    assert.deepEqual(first, PLUGIN_UI_CATALOG);
    assert.notEqual(first, PLUGIN_UI_CATALOG);
    first.slots[0]!.scopes = [];
    assert.notDeepEqual(first, PLUGIN_UI_CATALOG);
  });
});
