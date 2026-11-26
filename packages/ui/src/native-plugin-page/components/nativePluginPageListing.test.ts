import type { ZCodeNativePluginPageControlResult } from "@picode/shared";
import { describe, expect, it, vi } from "vitest";
import { listNativePluginPages } from "./nativePluginPageListing.js";

const workspace = { workspacePath: "/repo" };
const listed = { status: "listed", pages: [] } satisfies ZCodeNativePluginPageControlResult;

function fixture() {
  const control = vi.fn<Parameters<typeof listNativePluginPages>[0]["control"]>();
  let current = true;
  return {
    control,
    disconnect: () => { current = false; },
    list: () => listNativePluginPages({ control }, workspace, () => current),
  };
}

describe("native plugin page listing", () => {
  it("lists pages for the current workspace", async () => {
    const { control, list } = fixture();
    control.mockResolvedValueOnce(listed);
    await expect(list()).resolves.toEqual(listed);
    expect(control).toHaveBeenCalledExactlyOnceWith({ kind: "list", workspace });
  });

  it("ignores replies after disconnect", async () => {
    const { control, disconnect, list } = fixture();
    const pending = Promise.withResolvers<ZCodeNativePluginPageControlResult>();
    control.mockReturnValueOnce(pending.promise);
    const result = list();
    disconnect();
    pending.resolve(listed);
    await expect(result).resolves.toBeUndefined();
  });
});
