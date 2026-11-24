import { describe, expect, it, vi } from "vitest";
import type { NativePluginUiInvokeHandler, NativePluginUiNode } from "@/native-plugin-ui/index.js";
import { withNativePluginComposerContextActions } from "./inputContext.js";

const plugin = { contributionId: "toolbar", pluginId: "sample" };
const view: NativePluginUiNode = { type: "list", items: [
  { type: "button", action: "add", title: "Add", text: "Conventions", adds: "composer-context" },
  { type: "button", action: "run", title: "Run" },
] };

const fixture = () => ({
  view,
  plugin,
  allowedActions: ["run", "add"],
  onInvoke: vi.fn<NativePluginUiInvokeHandler>(async () => ({ status: "ok" })),
});

describe("composer context routes", () => {
  it("disables local actions outside the composer even when an invoke port is available", async () => {
    const input = fixture();
    const route = withNativePluginComposerContextActions(input);
    expect(route.allowedActions).toEqual(["run"]);
    await expect(route.invoke({ actionId: "add" })).resolves.toMatchObject({ status: "rejected" });
    expect(input.onInvoke).not.toHaveBeenCalled();
  });

  it("delivers declared text locally and preserves ordinary runner actions", async () => {
    const input = fixture();
    const add = vi.fn(() => true);
    const route = withNativePluginComposerContextActions({ ...input, add });
    expect(route.allowedActions).toEqual(["run", "add"]);
    await expect(route.invoke({ actionId: "add" })).resolves.toEqual({ status: "ok" });
    expect(add).toHaveBeenCalledWith({ ...plugin, actionId: "add", text: "Conventions" });
    expect(input.onInvoke).not.toHaveBeenCalled();
    await route.invoke({ actionId: "run" });
    expect(input.onInvoke).toHaveBeenCalledWith({ actionId: "run" });
  });
});
