import { describe, expect, it } from "vitest";
import { HOST_SHARED_PREFERENCE_IDS } from "./host-shared-preferences.js";
import { pluginHostPreferencesEventSchema } from "./plugin-host-preferences.js";

describe("plugin Host preferences event contract", () => {
  const event = {
    contractVersion: 1,
    changed: ["appearance.theme"],
    revision: 5,
    values: {
      "appearance.theme": "light",
      "appearance.locale": "system",
      "notifications.task.enabled": true,
      "notifications.task.soundEnabled": false,
    },
  };

  it("exposes the complete public snapshot and no internal fields", () => {
    const parsed = pluginHostPreferencesEventSchema.parse(event);
    expect(parsed).toEqual(event);
    expect(Object.keys(parsed.values).sort()).toEqual([...HOST_SHARED_PREFERENCE_IDS].sort());
  });

  it("rejects unsupported revisions, unknown keys and incomplete snapshots", () => {
    for (const payload of [
      { ...event, contractVersion: 2 },
      { ...event, revision: Number.MAX_SAFE_INTEGER + 1 },
      { ...event, initialized: true },
      { ...event, changed: ["locale"] },
      { ...event, changed: ["appearance.theme", "appearance.theme"] },
      { ...event, values: { ...event.values, token: "synthetic" } },
      { ...event, values: { ...event.values, "appearance.locale": "en-GB" } },
      { ...event, values: { "appearance.theme": "light" } },
    ]) {
      expect(pluginHostPreferencesEventSchema.safeParse(payload).success).toBe(false);
    }
  });
});
