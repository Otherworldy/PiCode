import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PLUGIN_UI_LIMITS, parsePluginUiContribution } from "./parse.js";

const HOST_VERSION = 1;

const READ_ACTION = {
  access: "read",
  id: "refresh",
  requires: ["session.read"],
  title: "Refresh",
} as const;

function parse(raw: Record<string, unknown>, declaredVersion = 1) {
  return parsePluginUiContribution({ declaredVersion, hostVersion: HOST_VERSION, raw });
}

function nativeEntry(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    actions: [READ_ACTION],
    capabilities: ["session.read"],
    id: "status",
    kind: "ui",
    renderer: "native",
    scope: "session",
    slot: "session.capsule.section",
    subscriptions: ["session.status.changed"],
    version: 1,
    view: {
      items: [
        { label: "Ready", type: "status" },
        { action: "refresh", title: "Refresh", type: "button" },
      ],
      type: "list",
    },
    ...overrides,
  };
}

function issueMessages(raw: Record<string, unknown>, declaredVersion = 1): string[] {
  return parse(raw, declaredVersion).issues.map((issue) => issue.message);
}

describe("native plugin gui contribution parsing", () => {
  it("allows workspace metadata reads and session writes on session.menu and session.row.badge", () => {
    for (const slot of ["session.menu", "session.row.badge"]) {
      const list = parse(nativeEntry({
        actions: [],
        capabilities: ["session.list", "session.create"],
        scope: "workspace",
        slot,
        subscriptions: [],
        view: { type: "text", text: "List" },
      }));
      const edit = parse(nativeEntry({
        actions: [],
        capabilities: ["session.rename", "session.pin", "session.unread", "session.archive", "session.deleteArchived"],
        scope: "workspace",
        slot,
        subscriptions: [],
        view: { type: "text", text: "Selected session" },
      }));
      assert.deepEqual(list.issues, [], slot);
      assert.deepEqual(edit.issues, [], slot);
    }
  });

  it("allows self-contained plugin actions without requiring host capabilities", () => {
    const parsed = parse(nativeEntry({
      actions: [{ id: "kill", title: "Stop", access: "write" }],
      capabilities: [],
      subscriptions: [],
      view: { type: "button", title: "Stop", action: "kill", tone: "destructive" },
    }));
    assert.deepEqual(parsed.issues, []);
    assert.equal(parsed.contribution?.actions[0]?.id, "kill");
    assert.deepEqual(parsed.contribution?.actions[0]?.requires, []);
  });

  it("accepts an optional bundle-local runner and rejects ambiguous paths", () => {
    assert.equal(
      parse(nativeEntry({ runner: "src/worker.mjs" })).contribution?.runner,
      "src/worker.mjs",
    );
    for (const runner of ["../runner.mjs", "/runner.mjs", "C:runner.mjs", "a\\b.mjs", "thing.js"]) {
      assert.equal(parse(nativeEntry({ runner })).contribution, null, runner);
    }
  });

  it("only initializes native dialogs with a declared read-only runner action", () => {
    const load = { id: "load", title: "Load", access: "read", requires: [] };
    const dialog = nativeEntry({
      slot: "app.dialog",
      scope: "workspace",
      view: { type: "text", text: { $bind: "$state.model" } },
      actions: [load],
      capabilities: [],
      subscriptions: [],
      runner: "runner/dialog.mjs",
      initialStateActionId: "load",
    });
    assert.equal(parse(dialog).contribution?.initialStateActionId, "load");
    for (const overrides of [
      { initialStateActionId: "unknown" },
      { runner: undefined },
      { slot: "workspace.sidePane.tab" },
      { actions: [{ ...load, access: "write" }] },
      { actions: [{ ...load, gesture: true }] },
      { renderer: "page", page: { entry: "dialog.html" } },
    ]) {
      assert.equal(parse({ ...dialog, ...overrides }).contribution, null);
    }
  });

  it("allows page renderer on every panel and section slot", () => {
    for (const [slot, scope] of [
      ["app.mainView", "app"],
      ["workspace.sidePane.tab", "workspace"],
      ["workspace.bottomPane.tab", "session"],
      ["app.dialog", "app"],
      ["settings.tab", "app"],
      ["session.capsule.section", "session"],
      ["session.header", "session"],
      ["session.tool.renderer", "session"],
      ["session.inline", "session"],
      ["session.interaction", "session"],
      ["session.composer.above", "session"],
      ["workspace.git.actions", "workspace"],
      ["workspace.files.actions", "workspace"],
      ["settings.section", "workspace"],
    ] as const) {
      const parsed = parse({
        id: `page-${slot}`,
        kind: "ui",
        page: { entry: "pages/view.html" },
        renderer: "page",
        scope,
        slot,
        version: 1,
      });
      assert.deepEqual(parsed.issues, [], slot);
      assert.equal(parsed.contribution?.primary?.renderer, "page", slot);
    }
  });

  it("accepts custom model menu actions and surface launchers in their own scopes", () => {
    for (const scope of ["workspace", "session"] as const) {
      const entry = nativeEntry({
        scope,
        slot: "session.composer.modelMenu",
        capabilities: [],
        subscriptions: [],
        actions: [{ id: "refresh", title: "Refresh", access: "read" }],
      });
      const action = parse(entry);
      assert.deepEqual(action.issues, []);
      assert.equal(action.contribution?.actions[0]?.id, "refresh");
      const launcher = parse({ ...entry, targetSurfaceId: "model-report" });
      assert.deepEqual(launcher.issues, []);
      assert.equal(launcher.contribution?.targetSurfaceId, "model-report");
    }
    assert.match(
      issueMessages(nativeEntry({ slot: "session.composer.modelMenu", scope: "app" }))[0] ?? "",
      /scope.*not allowed/u,
    );
  });

  it("limits popup actions to the Composer target and validates configured model launchers", () => {
    const slot = "session.composer.modelPopup";
    for (const scope of ["session", "workspace"]) {
      const entry = nativeEntry({ slot, scope, capabilities: [], subscriptions: [],
        actions: [{ id: "refresh", title: "Refresh", access: "read" }] });
      assert.deepEqual(parse(entry).issues, []);
      assert.match(issueMessages({ ...entry, confirmActionId: "save" })[0] ?? "", /configuredModel/);
    }
    assert.match(issueMessages(nativeEntry({ slot, scope: "app" }))[0] ?? "", /scope.*not allowed/u);
  });

  it("preserves a configured model display name separately from the menu title", () => {
    const entry = nativeEntry({
      scope: "workspace",
      slot: "session.composer.modelMenu",
      capabilities: [],
      subscriptions: [],
      title: "Configure…",
      actions: [{ id: "refresh", title: "Refresh", access: "read" }],
      targetSurfaceId: "model-report",
      confirmActionId: "confirm",
    });
    const configuredModel = {
      providerId: "test",
      modelId: "configurable",
      displayName: "Configurable",
      displayNameI18n: { "zh-CN": "可配置模型" },
    };
    const parsed = parse({ ...entry, configuredModel }).contribution;
    assert.equal(parsed?.title, "Configure…");
    assert.deepEqual(parsed?.configuredModel, configuredModel);
    assert.equal(parse({ ...entry, configuredModel: { ...configuredModel, displayName: 42 } }).contribution, null);
  });

  it("rejects page renderer on action and mention slots", () => {
    for (const [slot, scope] of [
      ["app.sidebar.nav", "app"],
      ["app.commandPalette", "app"],
      ["workspace.header.actions", "workspace"],
      ["workspace.menu", "workspace"],
      ["session.menu", "session"],
      ["session.row.badge", "session"],
      ["workspace.files.menu", "workspace"],
      ["session.capsule.badge", "session"],
      ["session.tool.actions", "session"],
      ["session.message.actions", "session"],
      ["session.selection.actions", "session"],
      ["session.composer.toolbar", "session"],
      ["session.composer.actionMenu", "session"],
      ["session.composer.modelMenu", "workspace"],
      ["session.composer.modelPopup", "workspace"],
      ["session.composer.footer", "session"],
      ["session.composer.contextProvider", "session"],
    ] as const) {
      const msg = issueMessages({
        id: `bad-${slot}`,
        kind: "ui",
        page: { entry: "pages/bad.html" },
        renderer: "page",
        scope,
        slot,
        version: 1,
      })[0] ?? "";
      assert.match(msg, /`renderer` "page" is not allowed in slot/u, slot);
    }
  });

  it("validates toolNames only on session.tool.renderer and session.tool.actions", () => {
    const ok = parse(nativeEntry({
      actions: [],
      capabilities: [],
      slot: "session.tool.renderer",
      subscriptions: [],
      toolNames: ["process_start", "process_list"],
      view: { type: "text", text: "Process" },
    }));
    assert.deepEqual(ok.issues, []);
    assert.deepEqual(ok.contribution?.toolNames, ["process_start", "process_list"]);

    const bad = issueMessages(nativeEntry({ toolNames: ["bash"] }));
    assert.match(bad[0] ?? "", /toolNames/);
  });

  it("rejects retired backgroundProcessSnapshot fields on ui entries", () => {
    const msgs = issueMessages(nativeEntry({ backgroundProcessSnapshot: true }));
    assert.match(msgs[0] ?? "", /retired/u);
  });

  it("allows composer context in composer slots only", () => {
    const button = { action: "refresh", adds: "composer-context", text: "Team rules", title: "Add", type: "button" };
    const view = { items: [button], type: "list" };
    assert.ok(parse(nativeEntry({ slot: "session.composer.toolbar", view })).contribution);
    assert.ok(parse(nativeEntry({ slot: "session.composer.actionMenu", view })).contribution);
    assert.ok(parse(nativeEntry({ slot: "session.composer.contextProvider", view })).contribution);
    assert.equal(parse(nativeEntry({ slot: "session.header", view })).contribution, null);
  });

  it("allows app-scoped page surfaces to declare platform file intents", () => {
    const parsed = parse({
      id: "main",
      kind: "ui",
      page: { entry: "app/index.html" },
      renderer: "page",
      scope: "app",
      slot: "app.mainView",
      capabilities: ["app.client.read", "platform.select-file", "platform.open-workspace-file", "platform.copy-text"],
      version: 1,
    });
    assert.deepEqual(parsed.issues, []);
  });

  it("validates dynamic bindings and enforces node depth limits", () => {
    let node: Record<string, unknown> = { text: { $bind: "status", fallback: "Idle" }, type: "text" };
    for (let i = 0; i < PLUGIN_UI_LIMITS.maxDepth; i += 1) {
      node = { items: [node], type: "list" };
    }
    assert.match(
      issueMessages(nativeEntry({ view: node }))[0] ?? "",
      new RegExp(`at most ${PLUGIN_UI_LIMITS.maxDepth} levels deep`, "u"),
    );
  });

  it("supports explicit fallback on newer ui versions", () => {
    const parsed = parse(
      {
        actions: [READ_ACTION],
        capabilities: ["session.read"],
        fallback: { renderer: "native", view: { text: "fallback", type: "text" } },
        id: "panel",
        kind: "ui",
        page: { entry: "pages/panel.html" },
        renderer: "page",
        scope: "session",
        slot: "workspace.sidePane.tab",
        version: 2,
      },
      2,
    );
    assert.equal(parsed.contribution?.version, 2);
    assert.equal(parsed.contribution?.primary, undefined);
    assert.equal(parsed.contribution?.fallback?.renderer, "native");
  });

  it("supports titleI18n on contribution and actions", () => {
    const parsed = parse(
      nativeEntry({
        title: "Processes",
        titleI18n: { "zh-CN": "进程", "en-US": "Processes" },
        actions: [
          {
            access: "write",
            id: "stop",
            requires: [],
            title: "Stop",
            titleI18n: { "zh-CN": "停止", "en-US": "Stop" },
          },
        ],
        capabilities: [],
        subscriptions: [],
        view: {
          type: "button",
          title: { $i18n: { "zh-CN": "停止", "en-US": "Stop" } },
          action: "stop",
        },
      }),
    );
    assert.deepEqual(parsed.issues, []);
    assert.deepEqual(parsed.contribution?.titleI18n, { "zh-CN": "进程", "en-US": "Processes" });
    assert.deepEqual(parsed.contribution?.actions[0]?.titleI18n, { "zh-CN": "停止", "en-US": "Stop" });
  });

  it("allows platform.untrusted-html-preview with page.previewBridge and rejects undeclared or escaping paths", () => {
    const valid = parse({
      actions: [],
      capabilities: ["platform.untrusted-html-preview"],
      id: "design-review",
      kind: "ui",
      page: { entry: "ui/index.html", previewBridge: "ui/bridge-script.asset.js" },
      renderer: "page",
      scope: "session",
      slot: "workspace.sidePane.tab",
      version: 1,
    });
    assert.deepEqual(valid.issues, []);
    assert.deepEqual(valid.contribution?.primary, {
      page: { entry: "ui/index.html", previewBridge: "ui/bridge-script.asset.js" },
      renderer: "page",
    });

    const missingCap = parse({
      actions: [],
      capabilities: [],
      id: "design-review",
      kind: "ui",
      page: { entry: "ui/index.html", previewBridge: "ui/bridge.js" },
      renderer: "page",
      scope: "session",
      slot: "workspace.sidePane.tab",
      version: 1,
    });
    assert.equal(missingCap.contribution, null);
    assert.ok(missingCap.issues.some((issue) => issue.message.includes("platform.untrusted-html-preview")));

    const escaping = parse({
      actions: [],
      capabilities: ["platform.untrusted-html-preview"],
      id: "design-review",
      kind: "ui",
      page: { entry: "ui/index.html", previewBridge: "../evil.js" },
      renderer: "page",
      scope: "session",
      slot: "workspace.sidePane.tab",
      version: 1,
    });
    assert.equal(escaping.contribution, null);
    assert.ok(escaping.issues.some((issue) => issue.message.includes("previewBridge")));

    const outsideSurface = parse({
      actions: [],
      capabilities: ["platform.untrusted-html-preview"],
      id: "design-review",
      kind: "ui",
      page: { entry: "ui/index.html", previewBridge: "shared/bridge.js" },
      renderer: "page",
      scope: "session",
      slot: "workspace.sidePane.tab",
      version: 1,
    });
    assert.equal(outsideSurface.contribution, null);
    assert.ok(outsideSurface.issues.some((issue) => issue.message.includes("page.entry")));
  });

  it("parses workspace.files.write with normalized pathPrefixes and optional pathPrefixes on workspace.files.read", () => {
    const valid = parse({
      actions: [
        {
          access: "write",
          execution: "job",
          id: "consolidate",
          requires: ["workspace.files.read", "workspace.files.write", "app.models.complete"],
          title: "Consolidate",
        },
      ],
      capabilities: [
        { id: "workspace.files.read", pathPrefixes: ["./.pi/memory/", ".pi/picode.json", ".pi/memory"] },
        { id: "workspace.files.write", pathPrefixes: ["./.pi/memory/"] },
        "plugin.config.read",
        "plugin.config.write",
        "app.models.read",
        "app.models.complete",
      ],
      id: "memory-pane",
      kind: "ui",
      page: { entry: "ui/index.html" },
      renderer: "page",
      runner: "runner/index.mjs",
      scope: "workspace",
      slot: "workspace.sidePane.tab",
      version: 1,
    });
    assert.deepEqual(valid.issues, []);
    assert.deepEqual(valid.contribution?.capabilityConstraints, {
      "workspace.files.read": { pathPrefixes: [".pi/memory", ".pi/picode.json"] },
      "workspace.files.write": { pathPrefixes: [".pi/memory"] },
    });
    assert.equal(valid.contribution?.actions[0]?.execution, "job");

    // workspace.files.write without pathPrefixes is rejected
    assert.match(
      issueMessages({
        actions: [],
        capabilities: ["workspace.files.write"],
        id: "bad-write-1",
        kind: "ui",
        page: { entry: "ui/index.html" },
        renderer: "page",
        scope: "workspace",
        slot: "workspace.sidePane.tab",
        version: 1,
      })[0] ?? "",
      /pathPrefixes/u,
    );

    // Unsafe prefixes (.., ., .git, Windows reserved names, unsupported capability constraints) are rejected
    for (const badPrefixes of [[], ["."], ["./"], ["../secret"], [".git/hooks"], [".pi/nul.md"], ["a\\b"]]) {
      assert.equal(
        parse({
          actions: [],
          capabilities: [{ id: "workspace.files.write", pathPrefixes: badPrefixes }],
          id: "bad-write-2",
          kind: "ui",
          page: { entry: "ui/index.html" },
          renderer: "page",
          scope: "workspace",
          slot: "workspace.sidePane.tab",
          version: 1,
        }).contribution,
        null,
        JSON.stringify(badPrefixes),
      );
    }

    // pathPrefixes on unrelated capability is rejected
    assert.match(
      issueMessages({
        actions: [],
        capabilities: [{ id: "plugin.config.read", pathPrefixes: [".pi/memory"] }],
        id: "bad-constraint",
        kind: "ui",
        page: { entry: "ui/index.html" },
        renderer: "page",
        scope: "workspace",
        slot: "workspace.sidePane.tab",
        version: 1,
      })[0] ?? "",
      /does not support `pathPrefixes`/u,
    );

    // Invalid action execution mode is rejected
    assert.match(
      issueMessages({
        actions: [{ access: "read", execution: "background", id: "run", requires: [], title: "Run" }],
        capabilities: [],
        id: "bad-exec",
        kind: "ui",
        page: { entry: "ui/index.html" },
        renderer: "page",
        scope: "workspace",
        slot: "workspace.sidePane.tab",
        version: 1,
      })[0] ?? "",
      /execution/u,
    );
  });
});
