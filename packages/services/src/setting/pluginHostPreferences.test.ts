import { describe, expect, it, vi } from "vitest";
import {
  HOST_SHARED_PREFERENCES_VERSION,
  appSettingsSchema,
  pluginHostPreferencesEventSchema,
  pluginHostPreferencesResponseSchema,
  type HostSharedPreferencesChangedEvent,
} from "@picode/shared";
import { createObservableSettingService } from "./observableSettingService.js";
import {
  createPluginHostPreferences,
  createPluginHostPreferencesSnapshotReader,
} from "./pluginHostPreferences.js";

function setup(initialized = true) {
  let stored = appSettingsSchema.parse({
    hostSharedPreferencesVersion: initialized ? 1 : undefined,
    themePreference: "dark",
  });
  const update = vi.fn(async (patch: unknown) => {
    stored = appSettingsSchema.parse({ ...stored, ...(patch as object) });
  });
  const get = vi.fn(async () => stored);
  const settings = createObservableSettingService({
    async ensureDefaultProject() {
      throw new Error("not used");
    },
    async updateDataBaseDir() {
      throw new Error("not used");
    },
    get,
    update,
  });
  const revoked = new Set<string>();
  const requireCapability = vi.fn((binding: string, capability: string) => {
    if (binding !== "issued" || revoked.has(capability)) throw new Error("revoked");
  });
  const preferences = createPluginHostPreferences({ requireCapability, settings });
  return { get, preferences, requireCapability, revoked, settings, update };
}

const gesture = () => true;

describe("plugin Host preference adapter", () => {
  it("reads public product keys, not the AppSettings object", async () => {
    const { preferences, requireCapability } = setup();
    await expect(preferences.read("issued")).resolves.toEqual({
      "appearance.locale": "system",
      "appearance.theme": "dark",
      "notifications.task.enabled": true,
      "notifications.task.soundEnabled": true,
    });
    expect(requireCapability.mock.calls).toEqual([
      ["issued", "app.settings.read"],
      ["issued", "app.settings.read"],
    ]);
  });

  it("validates public keys and calls the same owner as the product settings page", async () => {
    const { preferences, update } = setup();
    for (const patch of [
      { locale: "zh-CN" },
      { "appearance.theme": "neon" },
      { "appearance.theme": "light", hostSharedPreferencesVersion: 4 },
    ]) {
      await expect(preferences.write("issued", patch, gesture)).rejects.toThrow();
    }
    expect(update).not.toHaveBeenCalled();
    await expect(
      preferences.write(
        "issued",
        { "appearance.theme": "light", "appearance.locale": "system" },
        gesture,
      ),
    ).resolves.toEqual({ effect: "immediate", status: "saved" });
    expect(update.mock.calls).toEqual([[{ localePreference: "system", themePreference: "light" }]]);
  });

  it("requires a real gesture and rechecks write access after preparation", async () => {
    const { get, preferences, revoked, update } = setup();
    await expect(
      preferences.write("issued", { "appearance.theme": "light" }, () => false),
    ).rejects.toMatchObject({ code: "gesture-missing" });
    const current = await get();
    get.mockImplementationOnce(async () => {
      revoked.add("app.settings.write");
      return current;
    });
    await expect(
      preferences.write("issued", { "appearance.theme": "light" }, gesture),
    ).rejects.toThrow("revoked");
    expect(update).not.toHaveBeenCalled();
  });

  it("does not overwrite legacy migration", async () => {
    const { preferences, update } = setup(false);
    await expect(
      preferences.write("issued", { "appearance.theme": "light" }, gesture),
    ).rejects.toMatchObject({ code: "host-settings-not-initialized" });
    expect(update).not.toHaveBeenCalled();
  });

  it("withholds plugin reads and events until shared preferences are initialized", async () => {
    const { preferences, settings } = setup(false);
    const onChange = vi.fn();
    const close = preferences.subscribe("issued", onChange);
    await expect(preferences.read("issued")).rejects.toMatchObject({
      code: "host-settings-not-initialized",
    });
    await settings.update({ themePreference: "light" });
    expect(onChange).not.toHaveBeenCalled();
    await settings.update({ hostSharedPreferencesVersion: 1, themePreference: "dark" });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(pluginHostPreferencesEventSchema.parse(onChange.mock.calls[0]?.[0])).toEqual({
      changed: ["appearance.theme"],
      contractVersion: 1,
      revision: 2,
      values: {
        "appearance.locale": "system",
        "appearance.theme": "dark",
        "notifications.task.enabled": true,
        "notifications.task.soundEnabled": true,
      },
    });
    close();
  });

  it("delivers owner events for either writer and drops events after revocation", async () => {
    const { preferences, revoked, settings } = setup();
    const onChange = vi.fn();
    const close = preferences.subscribe("issued", onChange);
    await settings.update({ themePreference: "light" });
    expect(onChange).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        changed: ["appearance.theme"],
        revision: 1,
        values: expect.objectContaining({ "appearance.theme": "light" }),
      }),
    );
    revoked.add("app.settings.read");
    await settings.update({ themePreference: "dark" });
    revoked.clear();
    await settings.update({ themePreference: "light" });
    expect(onChange).toHaveBeenCalledTimes(1);
    close();
  });

  it("skips a malformed projection without losing the subscription", async () => {
    const { requireCapability, settings } = setup();
    const preferences = createPluginHostPreferences({
      requireCapability,
      settings: {
        ...settings,
        onDidChangeHostSharedPreferences(listener) {
          return settings.onDidChangeHostSharedPreferences((event) => {
            listener({ ...event, preferences: {} } as HostSharedPreferencesChangedEvent);
            listener(event);
          });
        },
      },
    });
    const onChange = vi.fn();
    const close = preferences.subscribe("issued", onChange);
    await settings.update({ themePreference: "light" });
    await settings.update({ themePreference: "dark" });
    expect(onChange).toHaveBeenCalledTimes(2);
    close();
  });

  it("can close when the owner reports a revoked initial event during registration", () => {
    const { requireCapability, revoked, settings } = setup();
    const unregister = vi.fn();
    const preferences = createPluginHostPreferences({
      requireCapability,
      settings: {
        ...settings,
        onDidChangeHostSharedPreferences(listener) {
          revoked.add("app.settings.read");
          listener({ initialized: true } as HostSharedPreferencesChangedEvent);
          return unregister;
        },
      },
    });
    const onChange = vi.fn();
    const close = preferences.subscribe("issued", onChange);
    expect(onChange).not.toHaveBeenCalled();
    expect(unregister).toHaveBeenCalledTimes(1);
    close();
    expect(unregister).toHaveBeenCalledTimes(1);
  });
});

describe("plugin Host preference snapshot reader", () => {
  const committed = appSettingsSchema.parse({
    hostSharedPreferencesRevision: 6,
    hostSharedPreferencesVersion: HOST_SHARED_PREFERENCES_VERSION,
    localePreference: "zh-CN",
    taskNotificationEnabled: false,
    taskNotificationSoundEnabled: true,
    themePreference: "light",
  });

  function readerFor(settings: { get(): Promise<typeof committed> }) {
    return createPluginHostPreferencesSnapshotReader(settings);
  }

  it("projects the committed public snapshot with the revision from the same read", async () => {
    const get = vi.fn(async () => committed);
    const read = readerFor({ get });
    const snapshot = await read();
    expect(get).toHaveBeenCalledTimes(1);
    expect(pluginHostPreferencesResponseSchema.parse({ snapshot, status: "available" })).toEqual({
      snapshot: {
        contractVersion: 1,
        revision: 6,
        values: {
          "appearance.locale": "zh-CN",
          "appearance.theme": "light",
          "notifications.task.enabled": false,
          "notifications.task.soundEnabled": true,
        },
      },
      status: "available",
    });
    // 只有公开载荷：没有初始化标记、落盘字段或原始 AppSettings。
    expect(Object.keys(snapshot ?? {}).sort()).toEqual(["contractVersion", "revision", "values"]);
  });

  it("reports revision 0 for legacy files that are initialized without a revision", async () => {
    const legacy = appSettingsSchema.parse({
      hostSharedPreferencesVersion: HOST_SHARED_PREFERENCES_VERSION,
      themePreference: "dark",
    });
    const snapshot = await readerFor({ get: async () => legacy })();
    expect(snapshot).toEqual({
      contractVersion: 1,
      revision: 0,
      values: {
        "appearance.locale": "system",
        "appearance.theme": "dark",
        "notifications.task.enabled": true,
        "notifications.task.soundEnabled": true,
      },
    });
  });

  it("withholds the schema defaults while the Host is not initialized", async () => {
    const uninitialized = appSettingsSchema.parse({ themePreference: "dark" });
    await expect(readerFor({ get: async () => uninitialized })()).resolves.toBeUndefined();
  });
});
