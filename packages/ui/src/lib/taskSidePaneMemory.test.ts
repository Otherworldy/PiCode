import { describe, expect, it } from "vitest";
import {
  claimPluginUiSidePaneAutoOpen,
  getSidePaneCollapsedPreference,
  readTaskSidePaneMemoryState,
  saveTaskSidePaneCollapsedPreference,
  saveTaskSidePaneMemoryState,
} from "./taskSidePaneMemory.js";
import { buildPluginUiSurfaceKey } from "../plugin-ui/contract.js";

const target = {
  workspacePath: "/project",
  sessionId: "session",
  pluginId: "plugin",
  serverName: "server",
  resourceUri: "ui://view",
};
const callKey = (changes = {}, toolCallId = "call") =>
  buildPluginUiSurfaceKey({ ...target, ...changes }, { kind: "toolCall", toolCallId });

describe("workspace side pane memory", () => {
  it("keeps owned and unscoped tabs while excluding another workspace's mounted browser", () => {
    const workspace = "workspace-memory-owner";
    const own = { id: "browser:own", type: "browser" as const, workspaceKey: workspace };
    const background = {
      id: "browser:background",
      type: "browser" as const,
      workspaceKey: "other",
    };
    const unscoped = { id: "git" as const, type: "git" as const };
    saveTaskSidePaneMemoryState(workspace, {
      sidePaneState: { tabs: [own, background, unscoped], activeTabId: own.id },
    });
    expect(readTaskSidePaneMemoryState(workspace).sidePaneState).toEqual({
      tabs: [own, unscoped],
      activeTabId: own.id,
    });
  });

  it("drops legacy persisted plan-detail tabs cleanly without crashing", () => {
    const workspace = "workspace-memory-legacy-plan-detail";
    const own = { id: "browser:own", type: "browser" as const, workspaceKey: workspace };
    const legacyPlanTab = {
      id: "plan-detail:ws:sess:tc-1",
      type: "plan-detail",
      workspaceKey: workspace,
      workspacePath: "/project",
      parentSessionId: "sess",
      toolCallId: "tc-1",
      markdown: "# Legacy Plan",
    };
    saveTaskSidePaneMemoryState(workspace, {
      sidePaneState: {
        tabs: [own, legacyPlanTab as never],
        activeTabId: legacyPlanTab.id,
      },
    });
    expect(readTaskSidePaneMemoryState(workspace).sidePaneState).toEqual({
      tabs: [own],
      activeTabId: own.id,
    });
  });
});

describe("MCP App automatic sidebar opening", () => {
  it("consumes a call across remounts without changing the saved close preference", () => {
    const workspace = "sidebar-remount";
    expect(claimPluginUiSidePaneAutoOpen(workspace, callKey())).toBe(true);
    saveTaskSidePaneCollapsedPreference(workspace, target.sessionId, true);
    saveTaskSidePaneMemoryState(workspace, { browserUrls: { tab: "about:blank" } });
    expect(claimPluginUiSidePaneAutoOpen(workspace, callKey())).toBe(false);
    expect(
      getSidePaneCollapsedPreference(readTaskSidePaneMemoryState(workspace), target.sessionId),
    ).toBe(true);
    expect(claimPluginUiSidePaneAutoOpen(workspace, callKey({}, "next-call"))).toBe(true);
  });
  it("isolates execution identity, session, source and actual tool calls", () => {
    const workspace = "sidebar-isolation";
    const keys = [
      callKey(),
      callKey({ sessionId: "other" }),
      callKey({ pluginId: "other" }),
      callKey({ serverName: "other" }),
      callKey({ resourceUri: "ui://other" }),
      callKey({ workspaceIdentity: "ssh:first:/project" }),
      callKey({ workspaceIdentity: "ssh:second:/project" }),
    ];
    for (const key of keys) expect(claimPluginUiSidePaneAutoOpen(workspace, key)).toBe(true);
    for (const key of keys) expect(claimPluginUiSidePaneAutoOpen(workspace, key)).toBe(false);
    expect(claimPluginUiSidePaneAutoOpen("other-workspace-cache", keys[0]!)).toBe(true);
  });
});
