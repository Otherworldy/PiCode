import { describe, expect, it } from "vitest";
import type { PluginGuiContribution } from "../contract.js";
import {
  filterGuiContributions,
  isNarrowPluginViewport,
  mergeStreamText,
  touchActivePageBudget,
} from "./filterContributions.js";

function contrib(partial: Partial<PluginGuiContribution>): PluginGuiContribution {
  return {
    pluginId: "b.plugin",
    contributionId: "c1",
    surfaceId: "c1",
    slot: "workspace.sidePane.tab",
    container: "panel",
    scope: "workspace",
    renderer: "native",
    title: "Title",
    actionIds: [],
    hasBackend: true,
    viewId: "v1",
    ...partial,
  };
}

describe("filterGuiContributions and client budgets", () => {
  it("filters by slot, session availability, and toolNames, and sorts deterministically", () => {
    const all: PluginGuiContribution[] = [
      contrib({ pluginId: "z.plug", contributionId: "s1", slot: "session.tool.renderer", scope: "session", toolNames: ["bash"] }),
      contrib({ pluginId: "a.plug", contributionId: "s2", slot: "session.tool.renderer", scope: "session", toolNames: ["process_start"] }),
      contrib({ pluginId: "a.plug", contributionId: "w1", slot: "workspace.sidePane.tab", scope: "workspace" }),
    ];

    expect(filterGuiContributions(all, { slot: "session.tool.renderer" })).toEqual([]);
    expect(
      filterGuiContributions(all, { slot: "session.tool.renderer", sessionId: "sess-1", toolName: "process_start" }).map(
        (c) => c.pluginId,
      ),
    ).toEqual(["a.plug"]);
    expect(
      filterGuiContributions(all, { slot: "workspace.sidePane.tab" }).map((c) => c.contributionId),
    ).toEqual(["w1"]);
  });

  it("caps stream windows, enforces LRU iframe budget, and detects narrow viewports", () => {
    const big = "x".repeat(70 * 1024);
    expect(mergeStreamText("old", big, false).length).toBe(64 * 1024);
    expect(mergeStreamText("old", "fresh", true)).toBe("fresh");

    let lru: string[] = [];
    for (const k of ["a", "b", "c", "d", "e", "f", "g"]) {
      lru = touchActivePageBudget(lru, k, 6);
    }
    expect(lru).toEqual(["b", "c", "d", "e", "f", "g"]);
    expect(isNarrowPluginViewport(390)).toBe(true);
    expect(isNarrowPluginViewport(1280)).toBe(false);
  });
});
