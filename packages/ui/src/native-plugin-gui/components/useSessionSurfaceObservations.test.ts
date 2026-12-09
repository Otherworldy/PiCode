import { describe, expect, it, vi } from "vitest";
import type { INativePluginGuiService } from "@picode/services";
import { Emitter } from "@picode/rpc";
import type { PluginGuiContribution } from "../contract.js";
import { reconcileMountedObservations } from "./useSessionSurfaceObservations.js";

const entry: PluginGuiContribution = {
  pluginId: "plugin",
  contributionId: "tab",
  viewId: "v1",
  hasBackend: true,
  scope: "session",
  renderer: "page",
  slot: "workspace.sidePane.tab",
  container: "panel",
  title: "History",
  surfaceId: "tab",
  actionIds: [],
};
const workspace = { workspacePath: "/repo", workspaceIdentity: "one" };
const ok = { status: "sessionObservation" as const, active: true };

describe("trusted session surface mount lifecycle", () => {
  it("tracks rendered instances, not a directory refresh or a workspace surface", () => {
    const request = vi.fn<INativePluginGuiService["request"]>(async () => ok);
    const service: INativePluginGuiService = {
      request,
      onGuiEvent: () => new Emitter<never>().event,
    };
    const first = new Map(),
      second = new Map();
    reconcileMountedObservations(first, service, workspace, "a", []);
    reconcileMountedObservations(first, service, workspace, "a", [
      { ...entry, scope: "workspace" },
    ]);
    expect(request).not.toHaveBeenCalled();
    reconcileMountedObservations(first, service, workspace, "a", [entry, { ...entry }]);
    reconcileMountedObservations(first, service, { ...workspace }, "a", [{ ...entry }]);
    reconcileMountedObservations(second, service, workspace, "a", [entry]);
    const [a, b] = request.mock.calls.map(([op]) => op);
    expect(a).toMatchObject({
      kind: "observeSessionSurface",
      action: "retain",
      sessionId: "a",
      viewId: "v1",
    });
    expect(b).not.toEqual(a);
    expect(request).toHaveBeenCalledTimes(2);
    reconcileMountedObservations(first, service, workspace, "b", []);
    expect(request).toHaveBeenLastCalledWith({ ...a, action: "release" });
    expect(second.size).toBe(1);
  });
  it("returns an acceptance that arrived after unmount, without retrying retain", async () => {
    const pending = Promise.withResolvers<typeof ok>();
    const request = vi.fn<INativePluginGuiService["request"]>(async (op) =>
      op.kind === "observeSessionSurface" && op.action === "retain" ? pending.promise : ok,
    );
    const service: INativePluginGuiService = {
      request,
      onGuiEvent: () => new Emitter<never>().event,
    };
    const owned = new Map();
    reconcileMountedObservations(owned, service, workspace, "a", [entry]);
    reconcileMountedObservations(owned, undefined, null, undefined, []);
    pending.resolve(ok);
    await request.mock.results[0]!.value;
    const first = request.mock.calls[0]![0];
    expect(request.mock.calls.map(([op]) => op)).toEqual([
      first,
      { ...first, action: "release" },
      { ...first, action: "release" },
    ]);
  });
});
