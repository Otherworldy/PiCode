import type { ZCodeNativePluginPageControlResult } from "@picode/shared";
import { describe, expect, it, vi } from "vitest";
import { listNativePluginPages } from "./nativePluginPageListing.js";

const workspace = { workspacePath: "/repo" };
const legacy = { status: "listed", pages: [] } satisfies ZCodeNativePluginPageControlResult;
const listing = {
  status: "listedWithNavigation",
  pages: [],
  navigationEntries: [],
} satisfies ZCodeNativePluginPageControlResult;

function fixture() {
  const control = vi.fn<Parameters<typeof listNativePluginPages>[0]["control"]>();
  let current = true;
  return {
    control,
    disconnect: () => { current = false; },
    list: () => listNativePluginPages({ control }, workspace, () => current),
  };
}

describe("native plugin page listing negotiation", () => {
  it("treats an empty navigation projection as a supported response", async () => {
    const { control, list } = fixture();
    control.mockResolvedValueOnce(listing);
    await expect(list()).resolves.toEqual(listing);
    expect(control).toHaveBeenCalledExactlyOnceWith({ kind: "listWithNavigation", workspace });
  });

  it("does not send a legacy fallback through a disconnected port", async () => {
    const { control, disconnect, list } = fixture();
    const pending = Promise.withResolvers<ZCodeNativePluginPageControlResult>();
    control.mockReturnValueOnce(pending.promise);
    const result = list();
    disconnect();
    pending.reject(new Error("Connection closed"));
    await expect(result).resolves.toBeUndefined();
    expect(control).toHaveBeenCalledExactlyOnceWith({ kind: "listWithNavigation", workspace });
  });

  it("ignores a legacy fallback reply after disconnect", async () => {
    const { control, disconnect, list } = fixture();
    const pending = Promise.withResolvers<ZCodeNativePluginPageControlResult>();
    control.mockResolvedValueOnce(legacy).mockReturnValueOnce(pending.promise);
    const result = list();
    await Promise.resolve();
    expect(control).toHaveBeenLastCalledWith({ kind: "list", workspace });
    disconnect();
    pending.resolve(legacy);
    await expect(result).resolves.toBeUndefined();
  });
});
