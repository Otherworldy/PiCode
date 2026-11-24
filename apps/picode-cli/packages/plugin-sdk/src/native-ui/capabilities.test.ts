import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PluginContribution, PluginUiContribution } from "../contract.js";
import { PLUGIN_UI_CONTRACT_VERSION } from "./catalog.js";
import { projectDeclaredUiCapabilities } from "./capabilities.js";

function uiContribution(overrides: Partial<PluginUiContribution>): PluginUiContribution {
  return {
    actions: [],
    capabilities: [],
    id: "panel",
    kind: "ui",
    required: false,
    scope: "session",
    slot: "session.panel",
    subscriptions: [],
    version: 1,
    ...overrides,
  };
}

describe("declared ui capabilities", () => {
  it("projects version, scope and availability from the public catalog", () => {
    const projection = projectDeclaredUiCapabilities([
      uiContribution({ capabilities: ["session.read"], id: "panel", required: true }),
      uiContribution({ capabilities: ["session.read", "session.input"], id: "composer" }),
      { id: "skill", kind: "skill", path: "skills/demo", required: false, version: 1 },
    ]);

    assert.deepEqual(
      projection.declarations.map(({ id, scope, version, available }) => ({
        available,
        id,
        scope,
        version,
      })),
      [
        // 顺序跟随公开目录，避免清单条目顺序改变 UI 列表。
        {
          available: true,
          id: "session.read",
          scope: "session",
          version: PLUGIN_UI_CONTRACT_VERSION,
        },
        {
          available: false,
          id: "session.input",
          scope: "session",
          version: PLUGIN_UI_CONTRACT_VERSION,
        },
      ],
    );
    const read = projection.declarations[0];
    assert.deepEqual(read?.contributionIds, ["panel", "composer"]);
    assert.equal(read?.required, true);
    assert.deepEqual(projection.declarations[1]?.contributionIds, ["composer"]);
    assert.equal(projection.declarations[1]?.required, false);
    assert.deepEqual(projection.unknown, []);
  });

  it("keeps unavailable capabilities false in declaration projections", () => {
    const projection = projectDeclaredUiCapabilities([
      uiContribution({
        capabilities: ["projects.read", "plugin.settings.write"],
        scope: "workspace",
        slot: "project.row",
      }),
    ]);
    assert.deepEqual(
      projection.declarations.map((declaration) => declaration.available),
      [true, false],
    );
  });

  it("reports ids the catalog does not know separately instead of guessing scope", () => {
    const projection = projectDeclaredUiCapabilities([
      // 清单解析已拦截未知 ID；这里防的是目录回退后遗留的旧声明。
      uiContribution({ capabilities: ["session.read", "session.noSuchCapability"] as string[] }),
    ]);
    assert.deepEqual(
      projection.declarations.map((declaration) => declaration.id),
      ["session.read"],
    );
    assert.deepEqual(projection.unknown, ["session.noSuchCapability"]);
  });

  it("returns nothing for plugins without ui contributions", () => {
    const contributions: PluginContribution[] = [
      { id: "ask", kind: "ask", entry: "ask.mjs", required: true, version: 2, tool: {} as never },
    ];
    assert.deepEqual(projectDeclaredUiCapabilities(contributions), {
      declarations: [],
      unknown: [],
    });
  });
});
