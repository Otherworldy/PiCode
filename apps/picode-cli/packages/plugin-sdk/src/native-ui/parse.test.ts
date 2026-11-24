import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { getPluginUiCapability } from "./catalog.js";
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
    slot: "session.capsule.body",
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

describe("native plugin ui contribution parsing", () => {
  it("parses only the versioned static session-menu intent and keeps executable verbs separate", () => {
    const menuAction = { kind: "open-own-installed-details", title: "Details", version: 1 };
    const raw = {
      slot: "session.menu", scope: "session", renderer: "native",
      capabilities: ["session.menu.openDetails"], menuAction,
    };
    const result = parse(raw);
    assert.deepEqual(result.issues, []);
    assert.deepEqual(result.contribution?.menuAction, menuAction);
    assert.deepEqual(result.contribution?.actions, []);
    assert.equal(getPluginUiCapability("session.menu.openDetails")?.supported, false);
    for (const overrides of [
      { runner: "runner.mjs" }, { actions: [READ_ACTION] }, { slot: "session.row" },
      { capabilities: ["session.panel.view"] }, { menuAction: { ...menuAction, version: 2 } },
      { menuAction: { ...menuAction, pluginId: "other" } },
      { view: { type: "text", text: "Other" } }, { menuAction: undefined },
    ]) {
      assert.equal(parse({ ...raw, ...overrides }).contribution, null);
    }
  });
  it("allows workspace metadata reads on list slots and session writes on the selected row", () => {
    for (const slot of ["session.row", "session.menu"]) {
      const list = parse(nativeEntry({
        actions: [], capabilities: ["session.list", "session.create"], scope: "workspace", slot,
        subscriptions: [], view: { type: "text", text: "List" },
      }));
      const edit = parse(nativeEntry({
        actions: [], capabilities: ["session.rename", "session.pin", "session.unread", "session.archive", "session.deleteArchived"], slot,
        subscriptions: [], view: { type: "text", text: "Selected session" },
      }));
      assert.deepEqual(list.issues, []);
      assert.deepEqual(edit.issues, []);
      assert.equal(parse(nativeEntry({ capabilities: ["session.list"], slot })).contribution, null);
    }
    assert.equal(getPluginUiCapability("session.group"), undefined);
    assert.equal(getPluginUiCapability("session.list")?.supported, true);
    assert.equal(getPluginUiCapability("session.rename")?.access, "write");
  });
  it("accepts an optional bundle-local runner and rejects ambiguous paths", () => {
    assert.equal(
      parse(nativeEntry({ runner: "src/worker.mjs" })).contribution?.runner,
      "src/worker.mjs",
    );
    assert.equal(parse(nativeEntry()).contribution?.runner, undefined);
    for (const runner of [
      "../runner.mjs",
      "/runner.mjs",
      "C:runner.mjs",
      "a\\b.mjs",
      "thing.js",
      "a//b.mjs",
      "https://a/b.mjs",
      "a/./b.mjs",
      `a${"\u0000"}.mjs`,
    ]) {
      assert.equal(parse(nativeEntry({ runner })).contribution, null, runner);
    }
  });
  it("accepts a bounded native entry with scoped references", () => {
    const parsed = parse(nativeEntry());
    assert.deepEqual(parsed.issues, []);
    const contribution = parsed.contribution;
    assert.ok(contribution);
    assert.equal(contribution.kind, "ui");
    assert.equal(contribution.slot, "session.capsule.body");
    assert.equal(contribution.scope, "session");
    assert.deepEqual(contribution.capabilities, ["session.read"]);
    assert.deepEqual(contribution.subscriptions, ["session.status.changed"]);
    assert.deepEqual(contribution.actions, [
      { access: "read", id: "refresh", requires: ["session.read"], title: "Refresh" },
    ]);
    assert.equal(contribution.primary?.renderer, "native");
    assert.equal(contribution.fallback, undefined);
  });

  it("accepts the expanded capsule block slot with the same session scope", () => {
    const parsed = parse(nativeEntry({ slot: "session.capsule.section" }));
    assert.deepEqual(parsed.issues, []);
    assert.equal(parsed.contribution?.slot, "session.capsule.section");
    // 展开区块不参与入口到正文的绑定：没有声明就不会带这个字段。
    assert.equal(parsed.contribution?.bodyContributionId, undefined);
    assert.match(
      issueMessages(nativeEntry({ scope: "workspace", slot: "session.capsule.section" }))[0] ?? "",
      /`scope` "workspace" is not allowed in slot "session.capsule.section"/u,
    );
  });

  it("allows composer context only in native composer toolbar views", () => {
    const button = { action: "refresh", adds: "composer-context", text: "Team rules", title: "Add", type: "button" };
    const view = { items: [{ items: [button], type: "list" }], type: "list" };
    const entry = nativeEntry({ view });
    assert.ok(parse({ ...entry, slot: "session.composer.toolbar" }).contribution);
    for (const slot of ["session.panel", "session.header", "session.capsule.body"]) {
      assert.equal(parse({ ...entry, slot }).contribution, null, slot);
    }
    const fallback = { renderer: "native", view };
    assert.equal(parse({
      ...entry, fallback, page: { entry: "pages/panel.html" }, renderer: "page", slot: "session.panel", view: undefined,
    }).contribution, null);
    assert.ok(parse({ ...entry, fallback, slot: "session.composer.toolbar" }, 2).contribution);
  });

  it("accepts a page renderer with a plugin-relative entry", () => {
    const parsed = parse({
      capabilities: ["session.read"],
      id: "panel",
      kind: "ui",
      page: { entry: "pages/panel.html" },
      renderer: "page",
      scope: "session",
      slot: "session.panel",
      version: 1,
    });
    assert.deepEqual(parsed.issues, []);
    assert.deepEqual(parsed.contribution?.primary, {
      page: { entry: "pages/panel.html" },
      renderer: "page",
    });
  });

  it("rejects slots, renderers and scopes outside the catalog", () => {
    assert.match(
      issueMessages(nativeEntry({ slot: "session.unknown" }))[0] ?? "",
      /unknown `slot`/u,
    );
    assert.match(
      issueMessages(
        nativeEntry({
          actions: [],
          capabilities: undefined,
          page: { entry: "a.html" },
          renderer: "page",
          scope: "workspace",
          slot: "project.row",
          subscriptions: undefined,
          view: undefined,
        }),
      )[0] ?? "",
      /`renderer` "page" is not allowed in slot "project.row"/u,
    );
    assert.match(
      issueMessages(nativeEntry({ scope: "workspace" }))[0] ?? "",
      /`scope` "workspace" is not allowed in slot "session.capsule.body"/u,
    );
  });

  it("rejects capabilities and events that are unknown or scoped elsewhere", () => {
    assert.match(
      issueMessages(nativeEntry({ capabilities: ["session.read", "session.unknown"] }))[0] ?? "",
      /unknown capability "session.unknown"/u,
    );
    assert.match(
      issueMessages(nativeEntry({ capabilities: ["workspace.files.read"] }))[0] ?? "",
      /capability "workspace.files.read" is not scoped to "session"/u,
    );
    assert.match(
      issueMessages(nativeEntry({ subscriptions: ["workspace.files.changed"] }))[0] ?? "",
      /event "workspace.files.changed" is not scoped to "session"/u,
    );
  });

  it("accepts the workspace change event on workspace entries only", () => {
    const parsed = parse(nativeEntry({
      actions: [],
      capabilities: ["workspace.section.run", "workspace.git.read"],
      scope: "workspace",
      slot: "workspace.git.actions",
      subscriptions: ["workspace.changed"],
      view: { type: "text", text: "Git" },
    }));
    assert.deepEqual(parsed.issues, []);
    assert.deepEqual(parsed.contribution?.subscriptions, ["workspace.changed"]);
    assert.match(
      issueMessages(nativeEntry({ subscriptions: ["workspace.changed"] }))[0] ?? "",
      /event "workspace.changed" is not scoped to "session"/u,
    );
  });

  it("lets a workspace session row declare session-scoped write capabilities", () => {
    const row = parse(nativeEntry({
      actions: [{ access: "write", gesture: true, id: "rename", requires: ["session.rename"], title: "Rename" }],
      capabilities: ["workspace.section.view", "session.rename"],
      scope: "workspace",
      slot: "session.row",
      subscriptions: [],
      view: { fields: [{ id: "title", title: "Title" }], submitAction: "rename", type: "form" },
    }));
    // 会话行挂在具体会话上：工作区作用域的声明可以携带会话作用域能力，执行时按该行的会话作用域绑定。
    assert.deepEqual(row.issues, []);
    assert.deepEqual(row.contribution?.capabilities, ["workspace.section.view", "session.rename"]);
    // 例外只给 `session.row`：别的槽位仍按「声明作用域 = 贡献作用域」拒绝。
    assert.match(
      issueMessages(nativeEntry({
        actions: [],
        capabilities: ["workspace.section.run", "session.read"],
        scope: "workspace",
        slot: "workspace.git.actions",
        subscriptions: [],
        view: { type: "text", text: "Git" },
      }))[0] ?? "",
      /capability "session.read" is not scoped to "workspace"/u,
    );
  });

  it("rejects view action references that the entry does not declare", () => {
    const parsed = parse(nativeEntry());
    assert.ok(parsed.contribution);
    const broken = parse(
      nativeEntry({
        view: { action: "missing", title: "Run", type: "button" },
      }),
    );
    assert.match(broken.issues[0]?.message ?? "", /unknown action "missing"/u);
    assert.equal(broken.contribution, null);
  });

  it("keeps action access consistent with required capabilities", () => {
    assert.match(
      issueMessages(
        nativeEntry({
          actions: [{ ...READ_ACTION, requires: ["session.input"] }],
          capabilities: ["session.read", "session.input"],
        }),
      )[0] ?? "",
      /read action "refresh" requires write capability "session.input"/u,
    );
    assert.match(
      issueMessages(
        nativeEntry({
          actions: [{ access: "write", id: "refresh", requires: [], title: "Refresh" }],
        }),
      )[0] ?? "",
      /write action "refresh" needs at least one write capability/u,
    );
    assert.match(
      issueMessages(
        nativeEntry({
          actions: [{ ...READ_ACTION, requires: ["session.read", "app.client.read"] }],
        }),
      )[0] ?? "",
      /action "refresh" requires capability "app.client.read" that the entry does not declare/u,
    );
    assert.match(
      issueMessages(nativeEntry({ actions: [READ_ACTION, READ_ACTION] }))[0] ?? "",
      /duplicate action id "refresh"/u,
    );
  });

  it("rejects page entries that leave the plugin package", () => {
    for (const entry of [
      "../panel.html",
      "/panel.html",
      "C:/panel.html",
      "pages\\panel.html",
      "panel.js",
    ]) {
      const parsed = parse({
        id: "panel",
        kind: "ui",
        page: { entry },
        renderer: "page",
        scope: "session",
        slot: "session.panel",
        version: 1,
      });
      assert.equal(parsed.contribution, null, entry);
      assert.match(
        parsed.issues[0]?.message ?? "",
        /`page\.entry` must be a plugin-relative `\.html` path/u,
      );
    }
  });

  it("keeps the declared renderer payload matching the renderer", () => {
    assert.match(
      issueMessages(nativeEntry({ page: { entry: "panel.html" } }))[0] ?? "",
      /`page` is only allowed with renderer "page"/u,
    );
    assert.match(
      issueMessages(
        nativeEntry({
          renderer: "page",
          page: { entry: "panel.html" },
          slot: "session.panel",
          view: { text: "hi", type: "text" },
        }),
      )[0] ?? "",
      /`view` is only allowed with renderer "native"/u,
    );
  });

  it("bounds the declarative view", () => {
    const deep = { items: [{ text: "hi", type: "text" }], type: "list" };
    let node: Record<string, unknown> = deep;
    for (let index = 0; index < PLUGIN_UI_LIMITS.maxDepth; index += 1) {
      node = { items: [node], type: "list" };
    }
    assert.match(
      issueMessages(nativeEntry({ view: node }))[0] ?? "",
      new RegExp(`at most ${PLUGIN_UI_LIMITS.maxDepth} levels deep`, "u"),
    );
    assert.match(
      issueMessages(
        nativeEntry({
          view: { text: "x".repeat(PLUGIN_UI_LIMITS.maxTextChars + 1), type: "text" },
        }),
      )[0] ?? "",
      new RegExp(`at most ${PLUGIN_UI_LIMITS.maxTextChars} characters`, "u"),
    );
    const items = Array.from({ length: PLUGIN_UI_LIMITS.maxListItems + 1 }, () => ({
      text: "hi",
      type: "text",
    }));
    assert.match(
      issueMessages(nativeEntry({ view: { items, type: "list" } }))[0] ?? "",
      new RegExp(`at most ${PLUGIN_UI_LIMITS.maxListItems} items`, "u"),
    );
    assert.match(
      issueMessages(
        nativeEntry({
          view: {
            columns: Array.from(
              { length: PLUGIN_UI_LIMITS.maxTableColumns + 1 },
              (_, index) => `c${index}`,
            ),
            rows: [],
            type: "table",
          },
        }),
      )[0] ?? "",
      new RegExp(`at most ${PLUGIN_UI_LIMITS.maxTableColumns} columns`, "u"),
    );
  });

  it("validates the explicit renderer fallback with the same rules", () => {
    const fallbackEntry = nativeEntry({
      fallback: { renderer: "native", view: { text: "fallback", type: "text" } },
      page: { entry: "pages/status.html" },
      renderer: "page",
      slot: "session.panel",
      view: undefined,
    });
    const parsed = parse(fallbackEntry);
    assert.deepEqual(parsed.issues, []);
    assert.equal(parsed.contribution?.primary?.renderer, "page");
    assert.deepEqual(parsed.contribution?.fallback, {
      renderer: "native",
      view: { text: "fallback", type: "text" },
    });

    assert.match(
      issueMessages(
        nativeEntry({
          fallback: { renderer: "native", view: { text: "fallback", type: "text" } },
        }),
      )[0] ?? "",
      /`fallback.renderer` must differ from "native"/u,
    );
    assert.match(
      issueMessages(
        nativeEntry({
          fallback: {
            renderer: "native",
            view: { action: "missing", title: "Run", type: "button" },
          },
          page: { entry: "pages/status.html" },
          renderer: "page",
          slot: "session.panel",
          view: undefined,
        }),
      )[0] ?? "",
      /unknown action "missing"/u,
    );
    assert.match(
      issueMessages(
        nativeEntry({
          fallback: { renderer: "page", page: { entry: "../escape.html" } },
          slot: "session.panel",
        }),
      )[0] ?? "",
      /`fallback\.page\.entry` must be a plugin-relative `\.html` path/u,
    );
  });

  it("keeps only the validated fallback for a newer contribution version", () => {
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
        slot: "session.panel",
        version: 2,
      },
      2,
    );
    assert.equal(parsed.contribution?.version, 2);
    assert.equal(parsed.contribution?.primary, undefined);
    assert.equal(parsed.contribution?.fallback?.renderer, "native");
    assert.deepEqual(
      parsed.issues.map(({ code, severity }) => [code, severity]),
      [["plugin_contribution_unsupported_version", "warning"]],
    );
  });

  it("requires a fallback when the contribution version is newer than the host", () => {
    const parsed = parse(nativeEntry({ version: 2 }), 2);
    assert.equal(parsed.contribution, null);
    assert.match(parsed.issues[0]?.message ?? "", /explicit `fallback` is required/u);
    assert.deepEqual(
      parsed.issues.map(({ code, severity }) => [code, severity]),
      [["plugin_contribution_unsupported_version", "error"]],
    );
  });
});

describe("native plugin app.page capability scope", () => {
  const pageEntry = (capabilities: string[]) =>
    parse(nativeEntry({
      actions: [],
      capabilities,
      page: { entry: "app/index.html" },
      renderer: "page",
      scope: "app",
      slot: "app.page",
      subscriptions: [],
      view: undefined,
    }));

  it("lets an app.page contribution declare the workspace-scoped select-file capability", () => {
    // 独立页挂在目标工作区的隔离帧上：文件选择是工作区级动作，声明与逐目标授予都在这条贡献上。
    const declared = pageEntry(["app.client.read", "platform.select-file"]);
    assert.deepEqual(declared.issues, []);
    assert.deepEqual(declared.contribution?.capabilities, ["app.client.read", "platform.select-file"]);
  });

  it("lets an app.page contribution declare the app-scoped copy-text capability", () => {
    // 复制写入的是客户端设备剪贴板，与工作区无关：声明作用域与贡献一致，不需要 select-file 那条例外。
    const declared = pageEntry(["app.client.read", "platform.copy-text"]);
    assert.deepEqual(declared.issues, []);
    assert.deepEqual(declared.contribution?.capabilities, ["app.client.read", "platform.copy-text"]);
  });

  it("lets an app.page contribution declare its independent workspace file open capability", () => {
    const declared = pageEntry(["app.client.read", "platform.open-workspace-file"]);
    assert.deepEqual(declared.issues, []);
    assert.deepEqual(declared.contribution?.capabilities, ["app.client.read", "platform.open-workspace-file"]);
  });

  it("does not let other app-scoped slots borrow the workspace capability", () => {
    assert.match(
      issueMessages(nativeEntry({
        actions: [],
        capabilities: ["platform.select-file"],
        renderer: "native",
        scope: "app",
        slot: "settings.page",
        subscriptions: [],
        view: { type: "text", text: "Settings" },
      }))[0] ?? "",
      /capability "platform.select-file" is not scoped to "app"/u,
    );
  });
});
