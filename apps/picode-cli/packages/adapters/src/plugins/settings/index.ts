/**
 * 插件设置与私有存储（OpenSpec `native-plugin-settings`，task 4.1）公开入口。
 * 只导出适配器、端口类型与纯函数；不挂 UI，也不改协议。
 */
export {
  PLUGIN_SETTINGS_SCHEMA_VERSION,
  PLUGIN_SETTINGS_SCOPES,
  PLUGIN_SETTINGS_VERSION_KEY,
  PluginSettingsError,
  type PluginSettingsBatchCall,
  type PluginPrivateStorageCommit,
  type PluginPrivateStorageReceipt,
  type PluginPrivateStorageView,
  type PluginPrivateStorageWriteCall,
  type PluginSettingsClearCall,
  type PluginSettingsCredentialPort,
  type PluginSettingsDiagnostic,
  type PluginSettingsDiagnosticCode,
  type PluginSettingsErrorCode,
  type PluginSettingsFieldState,
  type PluginSettingsFieldType,
  type PluginSettingsLegacySecret,
  type PluginSettingsMigrationStep,
  type PluginSettingsOwner,
  type PluginSettingsOwnerOptions,
  type PluginSettingsOwnerPort,
  type PluginSettingsPersistencePort,
  type PluginSettingsReadCall,
  type PluginSettingsReceipt,
  type PluginSettingsReceiptStatus,
  type PluginSettingsSchema,
  type PluginSettingsSchemaField,
  type PluginSettingsSchemaSource,
  type PluginSettingsScope,
  type PluginSettingsScopeRef,
  type PluginSettingsSensitiveCall,
  type PluginSettingsSensitiveClearCall,
  type PluginSettingsSource,
  type PluginSettingsStoredLayer,
  type PluginSettingsTarget,
  type PluginSettingsValueMap,
  type PluginSettingsView,
  type PluginSettingsViewStatus,
  type PluginSettingsWriteCall,
  type PluginUserConfigDeclarations,
} from "./contract.js";
export {
  PLUGIN_SETTINGS_DEFAULT_MIGRATIONS,
  PLUGIN_SETTINGS_ENVELOPE_V1_MIGRATION,
  PLUGIN_SETTINGS_MIGRATION_STATUSES,
  isMigratedPluginSettingsUsable,
  migratePluginSettingsLayer,
  splitLegacySensitiveValues,
  type LegacySensitiveSplit,
  type PluginSettingsLayerMigrationResult,
  type PluginSettingsMigrationStatus,
} from "./migration.js";
export {
  assertPluginSettingsValues,
  assertSensitivePluginSettingKey,
  createPluginMetadataSettingsSchemaSource,
  inspectStoredPluginSettings,
  pluginSettingsCredentialKey,
  pluginSettingsField,
  pluginSettingsSchemaFromManifest,
  pluginSettingsWorkspaceNamespace,
  type StoredPluginSettingsInspection,
} from "./schema.js";
export {
  createFilePluginSettingsPersistence,
  type FilePluginSettingsPersistenceOptions,
} from "./persistence.js";
export {
  createPluginSettingsCredentialPort,
  type PluginSettingsCredentialStore,
} from "./credential.js";
export {
  PLUGIN_PRIVATE_STORAGE_FILE,
  PLUGIN_PRIVATE_STORAGE_MAX_BYTES,
  PLUGIN_PRIVATE_STORAGE_MAX_KEYS,
  PLUGIN_PRIVATE_STORAGE_MAX_KEY_LENGTH,
  PLUGIN_PRIVATE_STORAGE_MAX_VALUE_LENGTH,
  readPluginPrivateStorageDocument,
  resolvePluginPrivateStorageLocation,
  updatePluginPrivateStorageDocument,
  writePluginPrivateStorageDocument,
  type PluginPrivateStorageLocation,
} from "./storage.js";
export { createPluginSettingsOwner } from "./owner.js";
