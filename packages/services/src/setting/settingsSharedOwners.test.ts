import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  HOST_SHARED_PREFERENCES_VERSION,
  buildHostSharedPreferencesInitializationPatch,
  buildHostSharedPreferencesSettingsPatch,
  readHostSharedPreferences,
} from "@picode/shared";
import { createObservableSettingService } from "./observableSettingService.js";
import { createSettingService } from "./settingService.js";

let homeDir: string | undefined;
afterEach(async () => {
  vi.unstubAllEnvs();
  if (homeDir) await rm(homeDir, { recursive: true, force: true });
});

async function setup() {
  homeDir = await mkdtemp(join(tmpdir(), "picode-setting-owners-"));
  vi.stubEnv("ZCODE_DESKTOP_HOME_DIR", homeDir);
  return [createSettingService(), createSettingService()] as const;
}

describe("shared preference settings transactions", () => {
  it("preserves preferences saved before the first seed across service instances", async () => {
    const [first, second] = await setup();
    const seed = buildHostSharedPreferencesInitializationPatch({
      themePreference: "dark",
      localePreference: "zh-CN",
      taskNotificationEnabled: false,
      taskNotificationSoundEnabled: false,
    });
    expect((await second.get()).hostSharedPreferencesVersion).toBeUndefined();
    await first.update(
      buildHostSharedPreferencesSettingsPatch(
        { themePreference: "light", localePreference: "system" },
        { resolvedLocale: "en-US" },
      ),
    );
    // An unrelated rewrite must carry the pre-seed intent through the file.
    await second.update({ keepAwakeWhileRunning: true });
    expect((await second.get()).hostSharedPreferencesVersion).toBeUndefined();

    const restarted = createSettingService();
    await restarted.update(seed);
    expect(await restarted.get()).toMatchObject({
      themePreference: "light",
      localePreference: "system",
      locale: "en-US",
      taskNotificationEnabled: false,
      taskNotificationSoundEnabled: false,
      keepAwakeWhileRunning: true,
      hostSharedPreferencesVersion: HOST_SHARED_PREFERENCES_VERSION,
      hostSharedPreferencesRevision: 2,
    });
  });

  it.each(["save first", "seed first"])(
    "merges a save racing the first seed (%s)",
    async (order) => {
      const [first, second] = await setup();
      // Settings written before seeding can already contain schema defaults (not user intent).
      await first.update({ keepAwakeWhileRunning: true });
      const seed = buildHostSharedPreferencesInitializationPatch({
        themePreference: "dark",
        localePreference: "zh-CN",
        taskNotificationEnabled: false,
        taskNotificationSoundEnabled: false,
      });
      expect((await second.get()).hostSharedPreferencesVersion).toBeUndefined();

      const save = () =>
        first.update(
          buildHostSharedPreferencesSettingsPatch({
            taskNotificationEnabled: true,
            taskNotificationSoundEnabled: true,
          }),
        );
      const initialize = () => second.update(seed);
      await Promise.all(order === "save first" ? [save(), initialize()] : [initialize(), save()]);

      expect(await second.get()).toMatchObject({
        themePreference: "dark",
        localePreference: "zh-CN",
        locale: "zh-CN",
        taskNotificationEnabled: true,
        taskNotificationSoundEnabled: true,
        hostSharedPreferencesVersion: HOST_SHARED_PREFERENCES_VERSION,
        hostSharedPreferencesRevision: 2,
      });
    },
  );

  it("does not allow a late initialization seed to overwrite a committed preference", async () => {
    const [first, second] = await setup();
    const staleSeed = buildHostSharedPreferencesInitializationPatch({
      ...readHostSharedPreferences({}),
      themePreference: "dark",
    });
    expect((await second.get()).hostSharedPreferencesVersion).toBeUndefined();
    await first.update(
      buildHostSharedPreferencesInitializationPatch(readHostSharedPreferences({})),
    );
    await first.update({ themePreference: "light" });
    const beforeRepeat = await second.get();
    await second.update(staleSeed);
    expect(beforeRepeat).toMatchObject({
      themePreference: "light",
      hostSharedPreferencesVersion: HOST_SHARED_PREFERENCES_VERSION,
      hostSharedPreferencesRevision: 2,
    });
    expect(await second.get()).toEqual(beforeRepeat);
  });

  it("publishes file-wide revisions instead of restarting per window", async () => {
    const owners = await setup();
    const first = createObservableSettingService(owners[0]);
    const second = createObservableSettingService(owners[1]);
    const revisions: number[] = [];
    first.onDidChangeHostSharedPreferences(({ revision }) => revisions.push(revision));
    second.onDidChangeHostSharedPreferences(({ revision }) => revisions.push(revision));
    await first.update({ themePreference: "light" });
    await first.update({ themePreference: "dark" });
    await second.update({ taskNotificationEnabled: false });
    await first.update({ keepAwakeWhileRunning: true });
    await second.update({ themePreference: "system" });
    expect(revisions).toEqual([1, 2, 3, 4]);
  });

  it("merges simultaneous writes from distinct settings owners", async () => {
    const [first, second] = await setup();
    await Promise.all([
      first.update({ themePreference: "light" }),
      second.update({ taskNotificationEnabled: false }),
    ]);
    expect(await first.get()).toMatchObject({
      themePreference: "light",
      taskNotificationEnabled: false,
    });
  });
});
