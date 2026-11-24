import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parsePluginContributions } from "./parse.js";
import { contributionKinds } from "./index.js";
import { validatePluginManifestContributions } from "../manifest.js";

const UI_ENTRY = {
  capabilities: ["session.read"],
  id: "status",
  kind: "ui",
  renderer: "native",
  scope: "session",
  slot: "session.capsule.body",
  view: { text: "Ready", type: "text" },
  version: 1,
};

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
    assert.deepEqual(
      parsed.contributions.map((entry) => entry.kind),
      ["skill", "ui", "toolPolicy"],
    );
    assert.deepEqual(contributionKinds(parsed.contributions), ["skill", "toolPolicy", "ui"]);
  });

  it("validates native ui independently from standard MCP declarations", () => {
    const parsed = parsePluginContributions({
      declaredMcpServerNames: ["app"],
      raw: { schemaVersion: 1, entries: [{ ...UI_ENTRY, server: "app" }] },
    });
    assert.deepEqual(parsed.contributions, []);
    assert.deepEqual(
      parsed.issues.map((issue) => issue.code),
      ["plugin_contribution_invalid"],
    );

    const withoutServer = parsePluginContributions({
      declaredMcpServerNames: ["app"],
      raw: { schemaVersion: 1, entries: [UI_ENTRY] },
    });
    assert.deepEqual(withoutServer.issues, []);
    assert.equal(withoutServer.contributions.length, 1);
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
            slot: "session.panel",
            version: 2,
          },
        ],
      },
    });
    assert.equal(parsed.contributions.length, 1);
    const [entry] = parsed.contributions;
    assert.equal(entry?.version, 2);
    assert.equal(entry?.kind === "ui" ? entry.primary : "missing", undefined);
    assert.deepEqual(
      parsed.issues.map(({ code, severity }) => [code, severity]),
      [["plugin_contribution_unsupported_version", "warning"]],
    );
  });

  it("rejects a newer ui entry without a usable fallback", () => {
    const parsed = parsePluginContributions({
      raw: { schemaVersion: 1, entries: [{ ...UI_ENTRY, version: 2 }] },
    });
    assert.deepEqual(parsed.contributions, []);
    assert.deepEqual(
      parsed.issues.map(({ code, severity }) => [code, severity]),
      [["plugin_contribution_unsupported_version", "error"]],
    );
  });

  it("reports ui reference problems from the manifest validator without reading ui.surfaces", () => {
    const result = validatePluginManifestContributions({
      name: "sample",
      contributions: {
        schemaVersion: 1,
        entries: [
          {
            ...UI_ENTRY,
            capabilities: ["session.unknown"],
          },
        ],
      },
      ui: { surfaces: [{ id: "editor", resourceUri: "ui://sample/editor.html", server: "app" }] },
    });
    assert.deepEqual(result.contributions, []);
    assert.equal(result.issues[0]?.code, "plugin_contribution_invalid");
    assert.match(result.issues[0]?.message ?? "", /unknown capability "session.unknown"/u);
  });
});

/**
 * 胶囊入口 → 正文的显式绑定（见 docs/specs/picode-native-plugin-session-capsule.md）。
 * 贡献 ID 在插件内唯一，所以入口与正文是两条贡献；入口只能用 `bodyContributionId`
 * 显式指向同一清单里的正文贡献，不能把自己的 ID 当正文目标。
 */
const CAPSULE_ENTRY = {
  capabilities: ["session.panel.view"],
  id: "capsule-entry",
  kind: "ui",
  renderer: "native",
  scope: "session",
  slot: "session.capsule.entry",
  title: "Capsule entry",
  version: 1,
  view: { text: "entry", type: "text" },
};
const CAPSULE_BODY = {
  capabilities: ["session.panel.view"],
  id: "capsule-body",
  kind: "ui",
  renderer: "native",
  scope: "session",
  slot: "session.capsule.body",
  title: "Capsule body",
  version: 1,
  view: { text: "body", type: "text" },
};

function capsuleEntry(bodyContributionId: unknown): Record<string, unknown> {
  return { ...CAPSULE_ENTRY, bodyContributionId };
}

describe("capsule entry to body binding", () => {
  it("binds an entry to a sibling body contribution with a different id", () => {
    const parsed = parsePluginContributions({
      raw: { schemaVersion: 1, entries: [capsuleEntry("capsule-body"), CAPSULE_BODY] },
    });
    assert.deepEqual(parsed.issues, []);
    assert.deepEqual(
      parsed.contributions.map((entry) => entry.id),
      ["capsule-entry", "capsule-body"],
    );
    const [entry, body] = parsed.contributions;
    assert.equal(entry?.kind, "ui");
    assert.equal(entry?.kind === "ui" ? entry.bodyContributionId : undefined, "capsule-body");
    assert.equal(body?.kind === "ui" ? body.bodyContributionId : undefined, undefined);
  });

  it("keeps an entry without a body reference; only the host refuses to list it", () => {
    const parsed = parsePluginContributions({
      raw: { schemaVersion: 1, entries: [CAPSULE_ENTRY] },
    });
    assert.deepEqual(parsed.issues, []);
    const [entry] = parsed.contributions;
    assert.equal(entry?.kind, "ui");
    assert.equal(entry?.kind === "ui" ? entry.bodyContributionId : "not-ui", undefined);
  });

  it("drops the entry when the reference is not a sibling body contribution", () => {
    const cases: Array<[string, Record<string, unknown> | undefined, RegExp]> = [
      ["missing target", undefined, /is not declared in this plugin/u],
      ["other entry slot", { ...CAPSULE_BODY, id: "capsule-body", slot: "session.capsule.entry" }, /must target a session\.capsule\.body contribution/u],
      ["side panel slot", { ...CAPSULE_BODY, slot: "session.panel" }, /must target a session\.capsule\.body contribution/u],
      ["non ui sibling", { id: "capsule-body", kind: "skill", path: "skills/demo" }, /must target a session\.capsule\.body contribution/u],
    ];
    for (const [label, sibling, message] of cases) {
      const parsed = parsePluginContributions({
        raw: {
          schemaVersion: 1,
          entries: [
            capsuleEntry("capsule-body"),
            ...(sibling ? [sibling] : []),
            { id: "guard", kind: "toolPolicy", tools: ["bash"], denyShell: true },
          ],
        },
      });
      const survivors = parsed.contributions.map((entry) => entry.id);
      assert.equal(survivors.includes("capsule-entry"), false, `entry survived: ${label}`);
      assert.equal(survivors.includes("guard"), true, `unrelated entry dropped: ${label}`);
      assert.deepEqual(
        parsed.issues.map(({ code, severity }) => [code, severity]),
        [["plugin_contribution_invalid", "error"]],
        `unexpected issues for ${label}`,
      );
      assert.match(parsed.issues[0]?.message ?? "", message, `wrong message for ${label}`);
    }
  });

  it("rejects the field outside the capsule entry slot and for malformed ids", () => {
    for (const entry of [
      { ...CAPSULE_BODY, bodyContributionId: "capsule-entry" },
      { ...UI_ENTRY, bodyContributionId: "status" },
      capsuleEntry("capsule body"),
      capsuleEntry(""),
      capsuleEntry(7),
    ]) {
      const parsed = parsePluginContributions({
        raw: { schemaVersion: 1, entries: [entry] },
      });
      assert.deepEqual(parsed.contributions, [], JSON.stringify(entry));
      assert.deepEqual(
        parsed.issues.map(({ code, severity }) => [code, severity]),
        [["plugin_contribution_invalid", "error"]],
        JSON.stringify(entry),
      );
    }
  });

  it("cannot reach a body declared by another plugin", () => {
    // 同一份清单就是同一插件：另一个插件的 `capsule-body` 在这份清单里不存在，因此按未声明拒绝。
    const parsed = parsePluginContributions({
      raw: { schemaVersion: 1, entries: [capsuleEntry("other-plugin-capsule-body")] },
    });
    assert.deepEqual(parsed.contributions, []);
    assert.match(parsed.issues[0]?.message ?? "", /is not declared in this plugin/u);
  });
});
