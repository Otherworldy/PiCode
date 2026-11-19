import type { ZCodeInstalledPluginSummary } from "@picode/shared";
import { describe, expect, it } from "vitest";
import {
  buildPluginInventorySignal,
  type PluginInventorySignalState,
} from "./usePluginUiSurfaces.js";

const installed = (
  id: string,
  overrides: Partial<ZCodeInstalledPluginSummary> = {},
): ZCodeInstalledPluginSummary => ({
  id,
  name: id,
  marketplace: "official",
  enabled: true,
  scope: "user",
  version: "1.0.0",
  ...overrides,
});

const state = (
  overrides: Partial<PluginInventorySignalState> = {},
): PluginInventorySignalState => ({
  workspacePath: "/workspace",
  workspaceIdentity: "workspace-identity",
  remoteSessionId: null,
  configScope: "user",
  contextGeneration: 1,
  installedPlugins: [],
  ...overrides,
});

const target = {
  workspacePath: "/workspace",
  workspaceIdentity: "workspace-identity",
};

describe("plugin ui surfaces inventory signal", () => {
  it("is empty when the management store is bound to another target", () => {
    expect(buildPluginInventorySignal(state({ workspacePath: "/other" }), target)).toBe("");
    expect(buildPluginInventorySignal(state({ workspaceIdentity: "other-identity" }), target)).toBe(
      "",
    );
    expect(buildPluginInventorySignal(state({ remoteSessionId: "attachment-B" }), target)).toBe("");
    expect(
      buildPluginInventorySignal(state({ remoteSessionId: "attachment-B" }), {
        ...target,
        remoteSessionId: "attachment-A",
      }),
    ).toBe("");
  });

  it("changes when a plugin version or update status changes", () => {
    const before = buildPluginInventorySignal(
      state({ installedPlugins: [installed("p1", { version: "1.0.0" })] }),
      target,
    );
    const after = buildPluginInventorySignal(
      state({ installedPlugins: [installed("p1", { version: "2.0.0" })] }),
      target,
    );
    const available = buildPluginInventorySignal(
      state({
        installedPlugins: [
          installed("p1", {
            version: "1.0.0",
            updateStatus: "update-available",
            latestVersion: "2.0.0",
          }),
        ],
      }),
      target,
    );
    expect(after).not.toBe(before);
    expect(available).not.toBe(before);
  });

  it("changes when a plugin is enabled, installed or the target is rebound", () => {
    const base = buildPluginInventorySignal(state({ installedPlugins: [installed("p1")] }), target);
    expect(
      buildPluginInventorySignal(
        state({ installedPlugins: [installed("p1", { enabled: false })] }),
        target,
      ),
    ).not.toBe(base);
    expect(
      buildPluginInventorySignal(
        state({ installedPlugins: [installed("p1"), installed("p2")] }),
        target,
      ),
    ).not.toBe(base);
    // A→B→A 回绑后 contextGeneration 变化，即使库存相同也要重读。
    expect(
      buildPluginInventorySignal(
        state({ contextGeneration: 2, installedPlugins: [installed("p1")] }),
        target,
      ),
    ).not.toBe(base);
  });
});
