import { z } from "zod";
import {
  HOST_SHARED_PREFERENCES_CONTRACT_VERSION,
  HOST_SHARED_PREFERENCES_DESCRIPTORS,
  HOST_SHARED_PREFERENCE_IDS,
  hostSharedPreferencesSchema,
  type HostSharedPreferences,
} from "./host-shared-preferences.js";

const { themePreference, localePreference, taskNotificationEnabled, taskNotificationSoundEnabled } =
  hostSharedPreferencesSchema.shape;

export const pluginHostPreferenceValuesSchema = z
  .strictObject({
    "appearance.theme": themePreference,
    "appearance.locale": localePreference,
    "notifications.task.enabled": taskNotificationEnabled,
    "notifications.task.soundEnabled": taskNotificationSoundEnabled,
  })
  .readonly();

export const pluginHostPreferencesEventSchema = z
  .strictObject({
    contractVersion: z.literal(HOST_SHARED_PREFERENCES_CONTRACT_VERSION),
    revision: z.number().int().nonnegative(),
    changed: z
      .array(z.enum(HOST_SHARED_PREFERENCE_IDS))
      .min(1)
      .max(HOST_SHARED_PREFERENCE_IDS.length)
      .refine((keys) => new Set(keys).size === keys.length)
      .readonly(),
    values: pluginHostPreferenceValuesSchema,
  })
  .readonly();

export type PluginHostPreferenceValues = z.infer<typeof pluginHostPreferenceValuesSchema>;
export type PluginHostPreferencesEvent = z.infer<typeof pluginHostPreferencesEventSchema>;

export const pluginHostPreferencesSnapshotSchema = pluginHostPreferencesEventSchema
  .unwrap()
  .omit({ changed: true })
  .readonly();
export type PluginHostPreferencesSnapshot = z.infer<typeof pluginHostPreferencesSnapshotSchema>;

/** Only the CLI on the private window-Host connection can make this request. */
export const pluginHostPreferencesRequestSchema = z.strictObject({});
export const pluginHostPreferencesResponseSchema = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("available"), snapshot: pluginHostPreferencesSnapshotSchema }),
  z.strictObject({ status: z.literal("unavailable") }),
]);

export const pluginHostPreferencesPatchSchema = pluginHostPreferenceValuesSchema
  .unwrap()
  .partial()
  .refine((patch) => Object.values(patch).some((value) => value !== undefined))
  .readonly();
export type PluginHostPreferencesPatch = z.infer<typeof pluginHostPreferencesPatchSchema>;

export const pluginHostPreferencesWriteResultSchema = z.strictObject({
  status: z.enum(["saved", "unavailable"]),
});

export function toPluginHostPreferenceValues(
  preferences: HostSharedPreferences,
): PluginHostPreferenceValues {
  return pluginHostPreferenceValuesSchema.parse(
    Object.fromEntries(
      HOST_SHARED_PREFERENCES_DESCRIPTORS.map(({ id, settingKey }) => [
        id,
        preferences[settingKey],
      ]),
    ),
  );
}
