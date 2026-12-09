import type { ZCodeNativePluginPageControlResult } from "@picode/shared";
import { describe, expect, it, vi } from "vitest";
import { createPageApiInspector } from "./nativePluginPageApiInspector.js";

const workspace = { workspacePath: "/test", workspaceIdentity: "local-a" };
const binding = { instanceId: "page-id" };
const query = { kind: "capability" as const, id: "platform.copy-text", versions: [1] };
const gesture = { status: "gesture_required", version: 1 } as const;

describe("mounted page capability queries", () => {
  it("requires both Host permission and the current client's actual clipboard endpoint, and never writes", async () => {
    const control = vi.fn(async (): Promise<ZCodeNativePluginPageControlResult> => ({ status: "apiAvailability", availability: gesture }));
    const copyText = { run: vi.fn(), authorize: vi.fn() };
    const current = () => true;
    const lan = createPageApiInspector({ control }, workspace, { binding }, current);
    const desktop = createPageApiInspector({ control }, workspace, { binding, copyText }, current);
    expect(await lan(query)).toEqual({ status: "unsupported_route", version: 1 });
    expect(await desktop(query)).toEqual(gesture);
    control.mockResolvedValueOnce({ status: "apiAvailability", availability: { status: "not_granted", version: 1 } });
    expect(await desktop(query)).toEqual({ status: "not_granted", version: 1 });
    expect(control).toHaveBeenLastCalledWith({ kind: "queryApi", workspace, instanceId: binding.instanceId, query });
    expect(copyText.authorize).not.toHaveBeenCalled();
    expect(copyText.run).not.toHaveBeenCalled();
  });

  it("cannot advertise call-scoped controls from an ordinary page even on a newer Host", async () => {
    const control = vi.fn(async (): Promise<ZCodeNativePluginPageControlResult> => ({status:"apiAvailability",availability:gesture}));
    const inspect = createPageApiInspector({control},workspace,{binding},()=>true);
    for (const id of ["session.toolInteraction.respond","session.toolInteraction.images"]) {
      expect(await inspect({...query,id})).toEqual({status:"unsupported_route",version:1});
    }
  });
  it("loses an in-flight positive receipt when this mount is retired", async () => {
    const receipt = Promise.withResolvers<ZCodeNativePluginPageControlResult>();
    const control = vi.fn(() => receipt.promise);
    let live = true;
    const inspect = createPageApiInspector({ control }, workspace, { binding }, () => live);
    const pending = inspect(query);
    live = false;
    receipt.resolve({ status: "apiAvailability", availability: gesture });
    expect(await pending).toEqual({ status: "stale_binding" });
    expect(await inspect(query)).toEqual({ status: "stale_binding" });
    expect(control).toHaveBeenCalledTimes(1);
  });
});
