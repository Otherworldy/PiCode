import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  bind,
  definePluginGui,
  definePluginManifest,
  getPluginGui,
  PLUGIN_GUI_HANDLE_SYMBOL,
  ui,
  validatePluginManifest,
} from "./index.js";

describe("definePluginGui authoring SDK", () => {
  it("builds a validated manifest fragment with piExtensions, dynamic views, and targetSurfaceId", () => {
    const manifest = definePluginManifest({
      name: "picode-process",
      version: "1.0.0",
      piExtensions: ["extensions/processes.ts"],
      surfaces: [
        {
          id: "capsule-badge",
          slot: "session.capsule.badge",
          scope: "session",
          title: "Processes",
          icon: "terminal",
          badge: bind("runningBadge"),
          targetSurfaceId: "process-panel",
          view: ui.badge(bind("runningBadge", "0"), { tone: "info" }),
        },
        {
          id: "process-panel",
          slot: "workspace.bottomPane.tab",
          scope: "session",
          title: "Processes",
          icon: "terminal",
          actions: [
            { id: "kill", title: "Stop", access: "write" },
          ],
          view: ui.column([
            ui.each(
              bind("processes", []),
              ui.row([
                ui.status(bind("$item.status", "running")),
                ui.text(bind("$item.command"), { tone: "mono" }),
                ui.button("Stop", "kill", {
                  tone: "destructive",
                  params: { id: bind("$item.id") },
                }),
              ]),
              { emptyText: "No processes" },
            ),
            ui.log(bind("activeStreamId"), { maxLines: 500 }),
          ]),
        },
      ],
    });

    const check = validatePluginManifest(manifest);
    assert.deepEqual(check.issues, []);
    assert.deepEqual(check.piExtensions, ["extensions/processes.ts"]);
    assert.equal(check.contributions.length, 2);
  });

  it("throws when definePluginGui uses an invalid slot or page in an action slot", () => {
    assert.throws(() =>
      definePluginGui({
        surfaces: [
          {
            id: "bad-nav",
            slot: "app.sidebar.nav",
            scope: "app",
            page: { entry: "ui/index.html" },
          },
        ],
      }),
    );
  });

  it("reads the injected GUI handle from Pi ExtensionAPI via symbol or property", () => {
    const fakeGui = { pluginId: "demo@picode-local", sessionId: "s1", workspaceKey: "/w" };
    const piWithProp = { gui: fakeGui };
    const piWithSymbol = { [PLUGIN_GUI_HANDLE_SYMBOL]: fakeGui };
    assert.equal(getPluginGui(piWithProp), fakeGui);
    assert.equal(getPluginGui(piWithSymbol), fakeGui);
    assert.equal(getPluginGui({}), undefined);
  });
});
