import { describe, expect, it, vi } from "vitest";
import type { AppSettings } from "@picode/shared";
import { guardHostSharedPreferencesInitialization } from "./hostSharedPreferencesInitialization.js";

function createService() {
  return {
    get: vi.fn(async () => ({}) as AppSettings),
    update: vi.fn(async () => {}),
    updateDataBaseDir: vi.fn(async () => {}),
    ensureDefaultProject: vi.fn(async () => ({ path: "/work", created: false })),
  };
}

describe("host shared preferences initialization boundary", () => {
  it("only accepts initialization from the local desktop attachment", async () => {
    const owner = createService();
    const seed = { hostSharedPreferencesVersion: 1, themePreference: "dark" as const };
    for (const mode of [
      { attachmentScopeKind: "local", clientMode: "web-remote-replayable" },
      { attachmentScopeKind: "remote", clientMode: "desktop-continuous" },
      undefined,
    ] as const) {
      await expect(guardHostSharedPreferencesInitialization(owner, mode).update(seed)).rejects.toThrow(
        /local desktop attachment/i,
      );
    }
    expect(owner.update).not.toHaveBeenCalled();

    await guardHostSharedPreferencesInitialization(owner, {
      attachmentScopeKind: "local", clientMode: "desktop-continuous",
    }).update(seed);
    expect(owner.update).toHaveBeenCalledTimes(1);
  });

  it("does not restrict ordinary preference saves or other setting calls", async () => {
    const owner = createService();
    const mobile = guardHostSharedPreferencesInitialization(owner);
    await mobile.update({ taskNotificationEnabled: false });
    expect(owner.update).toHaveBeenCalledWith({ taskNotificationEnabled: false }, undefined);
    await mobile.ensureDefaultProject("/home");
    expect(owner.ensureDefaultProject).toHaveBeenCalledWith("/home");
  });
});
