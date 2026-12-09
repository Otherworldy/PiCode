import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parsePluginContributions } from "./parse.js";
import { contributionKinds } from "./index.js";
import { validatePluginManifest, validatePluginManifestContributions } from "../manifest.js";

const UI_ENTRY = {
  capabilities: ["session.read"],
  id: "status",
  kind: "ui",
  renderer: "native",
  scope: "session",
  slot: "session.capsule.section",
  view: { text: "Ready", type: "text" },
  version: 1,
};

describe("legacy native tool contributions", () => {
  for (const kind of ["ask", "status"] as const) {
    it(`retains the plain v2 ${kind} entry without a page or additional grant`, () => {
      const entry = {
        id: kind, kind, version: 2, entry: "tools/native.mjs",
        tool: { name: "choose_destination", description: "Choose", inputSchema: { type: "object" } },
      };
      const parsed = parsePluginContributions({ raw: { schemaVersion: 1, entries: [entry] } });
      assert.deepEqual(parsed.issues, []);
      assert.deepEqual(parsed.contributions, [{ ...entry, required: true }]);
      assert.deepEqual(contributionKinds(parsed.contributions), [kind]);
    });
  }
});

describe("ui contribution wiring", () => {
  it("requires an explicit positive integer version for native UI", () => {
    for (const version of [undefined, "1", 0, 1.5]) {
      const result = parsePluginContributions({
        raw: { schemaVersion: 1, entries: [{ ...UI_ENTRY, version }] },
      });
      assert.deepEqual(result.contributions, []);
      assert.equal(result.issues[0]?.code, "plugin_contribution_invalid");
    }
  });

  it("keeps the native ui entry alongside other contributions", () => {
    const parsed = parsePluginContributions({
      raw: {
        schemaVersion: 1,
        entries: [
          { id: "skill", kind: "skill", path: "skills/demo" },
          UI_ENTRY,
          { id: "guard", kind: "toolPolicy", tools: ["bash"], denyShell: true },
        ],
      },
    });
    assert.deepEqual(parsed.issues, []);
    assert.deepEqual(parsed.contributions.map((e) => e.kind), ["skill", "ui", "toolPolicy"]);
    assert.deepEqual(contributionKinds(parsed.contributions), ["skill", "toolPolicy", "ui"]);
  });

  it("diagnoses retired workspace Todos entries while preserving other UI, skills and Pi extensions", () => {
    const workspaceEntry = {
      ...UI_ENTRY,
      capabilities: ["workspace.automations.read"],
      scope: "workspace",
      slot: "workspace.sidePane.tab",
      subscriptions: ["workspace.automations.changed"],
    };
    const parsed = validatePluginManifest({
      contributions: {
        schemaVersion: 1,
        entries: [
          { ...workspaceEntry, id: "old-slot", slot: "workspace.todos.actions" },
          { ...workspaceEntry, id: "old-read", capabilities: ["workspace.todos.read"] },
          { ...workspaceEntry, id: "old-complete", capabilities: ["workspace.todos.complete"] },
          { ...workspaceEntry, id: "old-event", subscriptions: ["workspace.todos.changed"] },
          { ...workspaceEntry, id: "automations" },
          { id: "skill", kind: "skill", path: "skills/demo" },
        ],
      },
      piExtensions: ["extensions/demo.mjs"],
    });

    assert.deepEqual(
      parsed.issues.map(({ code, message }) => [code, message]),
      [
        ["plugin_contribution_invalid", '[0] "old-slot": unknown `slot` "workspace.todos.actions"'],
        ["plugin_contribution_invalid", '[1] "old-read": unknown capability "workspace.todos.read"'],
        ["plugin_contribution_invalid", '[2] "old-complete": unknown capability "workspace.todos.complete"'],
        ["plugin_contribution_invalid", '[3] "old-event": unknown event "workspace.todos.changed"'],
      ],
    );
    assert.deepEqual(parsed.contributions.map(({ id }) => id), ["automations", "skill"]);
    assert.deepEqual(parsed.piExtensions, ["extensions/demo.mjs"]);
  });

  it("validates targetSurfaceId and button openSurface references within the same manifest", () => {
    const parsed = parsePluginContributions({
      raw: {
        schemaVersion: 1,
        entries: [
          {
            id: "nav",
            kind: "ui",
            version: 1,
            slot: "app.sidebar.nav",
            scope: "app",
            renderer: "native",
            title: "Processes",
            targetSurfaceId: "main-view",
            view: { type: "text", text: "Processes" },
          },
          {
            id: "main-view",
            kind: "ui",
            version: 1,
            slot: "app.mainView",
            scope: "app",
            renderer: "page",
            page: { entry: "ui/index.html" },
          },
        ],
      },
    });
    assert.deepEqual(parsed.issues, []);
    assert.equal(parsed.contributions.length, 2);

    const broken = parsePluginContributions({
      raw: {
        schemaVersion: 1,
        entries: [
          {
            id: "nav",
            kind: "ui",
            version: 1,
            slot: "app.sidebar.nav",
            scope: "app",
            renderer: "native",
            targetSurfaceId: "missing-view",
            view: { type: "text", text: "Broken" },
          },
        ],
      },
    });
    assert.deepEqual(broken.contributions, []);
    assert.match(broken.issues[0]?.message ?? "", /must target a panel or section/);
  });

  it("degrades a newer ui entry to its explicit fallback with a warning", () => {
    const parsed = parsePluginContributions({
      raw: {
        schemaVersion: 1,
        entries: [
          {
            ...UI_ENTRY,
            fallback: { renderer: "native", view: { text: "Fallback", type: "text" } },
            page: { entry: "pages/status.html" },
            renderer: "page",
            slot: "workspace.sidePane.tab",
            version: 2,
          },
        ],
      },
    });
    assert.equal(parsed.contributions.length, 1);
    assert.deepEqual(
      parsed.issues.map(({ code, severity }) => [code, severity]),
      [["plugin_contribution_unsupported_version", "warning"]],
    );
  });

  it("reports ui reference problems from the manifest validator without reading ui.surfaces", () => {
    const result = validatePluginManifestContributions({
      name: "sample",
      contributions: {
        schemaVersion: 1,
        entries: [{ ...UI_ENTRY, capabilities: ["session.unknown"] }],
      },
      ui: { surfaces: [{ id: "editor", resourceUri: "ui://sample/editor.html", server: "app" }] },
    });
    assert.deepEqual(result.contributions, []);
    assert.match(result.issues[0]?.message ?? "", /unknown capability "session.unknown"/u);
  });
});

const SNAPSHOT_TOOL = {
  name: "report_progress",
  description: "Report progress",
  inputSchema: { type: "object", properties: { summary: { type: "string" } } },
};

describe("retired background process snapshot fields", () => {
  it("rejects backgroundProcessSnapshot and local-ipc-v1 on status and ask entries", () => {
    for (const extra of [
      { backgroundProcessSnapshot: true },
      { backgroundProcessSnapshotTransport: "local-ipc-v1" },
      { "local-ipc-v1": true },
    ]) {
      const parsed = parsePluginContributions({
        raw: {
          schemaVersion: 1,
          entries: [
            {
              entry: "status.mjs",
              id: "progress",
              kind: "status",
              tool: SNAPSHOT_TOOL,
              version: 2,
              ...extra,
            },
          ],
        },
      });
      assert.deepEqual(parsed.contributions, []);
      assert.equal(parsed.issues[0]?.code, "plugin_contribution_invalid");
      assert.match(parsed.issues[0]?.message ?? "", /retired/u);
    }
  });
});

describe("piExtensions manifest field", () => {
  it("accepts valid plugin-relative extension paths and rejects escaping or malformed paths", () => {
    const valid = validatePluginManifest({
      name: "demo",
      piExtensions: ["extensions/index.ts", "dist/worker.mjs"],
    });
    assert.deepEqual(valid.issues, []);
    assert.deepEqual(valid.piExtensions, ["extensions/index.ts", "dist/worker.mjs"]);

    for (const badPath of [
      "../outside.ts",
      "/abs/ext.ts",
      "C:/win/ext.ts",
      "sub\\ext.ts",
      "./rel.ts",
      "ext.txt",
      "ext.ts?foo=bar",
    ]) {
      const res = validatePluginManifest({
        name: "demo",
        piExtensions: [badPath],
      });
      assert.deepEqual(res.piExtensions, [], badPath);
      assert.equal(res.issues[0]?.code, "plugin_contribution_invalid", badPath);
    }
  });
});

describe("mode and dynamic toolPolicy contributions", () => {
  it("parses localized mode metadata and validates whenMode + readOnly toolPolicy", () => {
    const parsed = parsePluginContributions({
      raw: {
        schemaVersion: 1,
        entries: [
          {
            id: "plan-mode",
            kind: "mode",
            modeId: "plan",
            title: "Plan",
            titleI18n: { "en-US": "Plan", "zh-CN": "计划" },
            description: "Plan before editing",
            descriptionI18n: { "en-US": "Plan before editing", "zh-CN": "先规划再动手" },
            icon: "lightbulb",
            exclusive: true,
            slashCommand: "/plan",
          },
          {
            id: "plan-readonly",
            kind: "toolPolicy",
            whenMode: "plan",
            readOnly: true,
            denyShell: true,
            tools: ["plan_submit", "plan_progress"],
          },
        ],
      },
    });
    assert.deepEqual(parsed.issues, []);
    assert.equal(parsed.contributions.length, 2);
    const mode = parsed.contributions[0];
    assert.equal(mode?.kind, "mode");
    if (mode?.kind === "mode") {
      assert.equal(mode.modeId, "plan");
      assert.equal(mode.exclusiveGroup, "session-mode");
      assert.equal(mode.slashCommand, "plan");
      assert.equal(mode.titleI18n?.["zh-CN"], "计划");
    }
    const policy = parsed.contributions[1];
    assert.equal(policy?.kind, "toolPolicy");
    if (policy?.kind === "toolPolicy") {
      assert.equal(policy.whenMode, "plan");
      assert.equal(policy.readOnly, true);
      assert.deepEqual(policy.tools, ["plan_submit", "plan_progress"]);
    }
  });

  it("parses allowShell so a readOnly policy can keep terminal investigation", () => {
    const parsed = parsePluginContributions({
      raw: {
        schemaVersion: 1,
        entries: [
          { id: "plan-mode", kind: "mode", modeId: "plan", title: "Plan" },
          {
            id: "plan-readonly",
            kind: "toolPolicy",
            whenMode: "plan",
            readOnly: true,
            allowShell: true,
            tools: ["plan_submit"],
          },
        ],
      },
    });
    assert.deepEqual(parsed.issues, []);
    const policy = parsed.contributions[1];
    assert.equal(policy?.kind, "toolPolicy");
    if (policy?.kind === "toolPolicy") {
      assert.equal(policy.readOnly, true);
      assert.equal(policy.allowShell, true);
      assert.equal(policy.denyShell, false);
    }
  });

  it("rejects allowShell together with denyShell and rejects allowShell alone as the only tightening", () => {
    const conflicting = parsePluginContributions({
      raw: {
        schemaVersion: 1,
        entries: [
          {
            id: "guard",
            kind: "toolPolicy",
            readOnly: true,
            allowShell: true,
            denyShell: true,
            tools: ["plan_submit"],
          },
        ],
      },
    });
    assert.equal(conflicting.contributions.length, 0);
    assert.match(conflicting.issues[0]?.message ?? "", /mutually exclusive/u);

    const onlyAllowShell = parsePluginContributions({
      raw: {
        schemaVersion: 1,
        entries: [
          { id: "guard", kind: "toolPolicy", allowShell: true, tools: ["plan_submit"] },
        ],
      },
    });
    assert.equal(onlyAllowShell.contributions.length, 0);
    assert.match(onlyAllowShell.issues[0]?.message ?? "", /must tighten something/u);
  });

  it("rejects duplicate modeId and dangling toolPolicy.whenMode references", () => {
    const parsed = parsePluginContributions({
      raw: {
        schemaVersion: 1,
        entries: [
          { id: "m1", kind: "mode", modeId: "plan", title: "Plan" },
          { id: "m2", kind: "mode", modeId: "plan", title: "Plan 2" },
          { id: "p1", kind: "toolPolicy", whenMode: "missing", readOnly: true },
        ],
      },
    });
    assert.equal(parsed.contributions.length, 1);
    assert.equal(parsed.issues.length, 2);
    assert.equal(parsed.issues[0]?.code, "plugin_contribution_duplicate_id");
    assert.match(parsed.issues[1]?.message ?? "", /must reference a `mode`/u);
  });

  it("validates dangling row.openSurface references inside collapsible bodies", () => {
    const parsed = parsePluginContributions({
      raw: {
        schemaVersion: 1,
        entries: [
          {
            id: "drawer",
            kind: "ui",
            version: 1,
            slot: "session.composer.above",
            scope: "session",
            surfaceId: "drawer",
            title: "Drawer",
            renderer: "native",
            capabilities: [],
            view: {
              type: "collapsible",
              variant: "composerDrawer",
              header: { type: "text", text: "Header" },
              body: {
                type: "row",
                openSurface: { surfaceId: "missing-panel" },
                children: [{ type: "text", text: "Click" }],
              },
            },
          },
        ],
      },
    });
    assert.equal(parsed.contributions.length, 0);
    assert.equal(parsed.issues.length, 1);
    assert.match(parsed.issues[0]?.message ?? "", /openSurface\.surfaceId.*missing-panel/u);
  });
});
