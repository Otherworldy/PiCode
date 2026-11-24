/**
 * 设置 schema 与字段校验：清单 `userConfig` 是唯一来源，宿主不发明字段。
 * 纯函数：不读文件、不写诊断，方便在安装审查与设置适配器之间共用同一口径。
 */
import { createHash } from "node:crypto";
import type { PluginOptionValue, PluginOptionValues } from "@picode/contracts";
import { setOwnProperty } from "./own-property.js";
import {
  PLUGIN_SETTINGS_SCHEMA_VERSION,
  PLUGIN_SETTINGS_VERSION_KEY,
  PluginSettingsError,
  type PluginSettingsDiagnostic,
  type PluginSettingsFieldType,
  type PluginSettingsSchema,
  type PluginSettingsSchemaSource,
  type PluginSettingsScope,
  type PluginSettingsStoredLayer,
  type PluginSettingsValueMap,
  type PluginUserConfigDeclarations,
} from "./contract.js";

const FIELD_TYPES: readonly PluginSettingsFieldType[] = [
  "string",
  "number",
  "boolean",
  "directory",
  "file",
];

function fieldTypeOf(declared: string | undefined): PluginSettingsFieldType {
  return FIELD_TYPES.find((type) => type === declared) ?? "string";
}

function isSupportedDefault(value: unknown): value is PluginOptionValue {
  return typeof value === "string" || typeof value === "boolean" || typeof value === "number";
}

/**
 * 清单声明 → 设置 schema。
 * 字段顺序沿用清单顺序；未知类型按 `string` 处理，与既有 user_config 解析一致。
 */
export function pluginSettingsSchemaFromManifest(input: {
  pluginId: string;
  userConfig?: PluginUserConfigDeclarations;
  version?: number;
}): PluginSettingsSchema {
  const fields: PluginSettingsSchema["fields"] = [];
  for (const [key, declared] of Object.entries(input.userConfig ?? {})) {
    if (key === PLUGIN_SETTINGS_VERSION_KEY) continue;
    fields.push({
      key,
      type: fieldTypeOf(declared.type),
      sensitive: declared.sensitive === true,
      required: declared.required === true,
      ...(isSupportedDefault(declared.default) ? { default: declared.default } : {}),
    });
  }
  return {
    pluginId: input.pluginId,
    version: input.version ?? PLUGIN_SETTINGS_SCHEMA_VERSION,
    fields,
  };
}

/** 按插件元数据装配 schema 来源；宿主把它注入设置 owner，插件看不到别的插件声明。 */
export function createPluginMetadataSettingsSchemaSource(
  plugins: readonly {
    id: string;
    userConfig?: PluginUserConfigDeclarations;
  }[],
): PluginSettingsSchemaSource {
  const schemas = new Map<string, PluginSettingsSchema>();
  for (const plugin of plugins) {
    schemas.set(
      plugin.id,
      pluginSettingsSchemaFromManifest({ pluginId: plugin.id, userConfig: plugin.userConfig }),
    );
  }
  return {
    read: (pluginId) => schemas.get(pluginId),
  };
}

export function pluginSettingsField(
  schema: PluginSettingsSchema,
  key: string,
): PluginSettingsSchema["fields"][number] | undefined {
  return schema.fields.find((field) => field.key === key);
}

export function isPluginSettingsValueOfType(
  type: PluginSettingsFieldType,
  value: unknown,
): value is PluginOptionValue {
  switch (type) {
    case "boolean":
      return typeof value === "boolean";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "directory":
    case "file":
      return typeof value === "string" && value.trim().length > 0;
    case "string":
      return typeof value === "string";
  }
}

/**
 * 写入前的字段校验：未知键、敏感字段、类型不符都在这里拒绝。
 * 敏感字段必须走 `setSensitive`，不能混进配置值里。
 */
export function assertPluginSettingsValues(
  schema: PluginSettingsSchema,
  values: PluginSettingsValueMap,
): void {
  for (const [key, value] of Object.entries(values)) {
    if (key === PLUGIN_SETTINGS_VERSION_KEY) {
      throw new PluginSettingsError(
        "plugin_settings_unknown_key",
        `Plugin setting key is reserved by the host: ${key}`,
      );
    }
    const field = pluginSettingsField(schema, key);
    if (!field) {
      throw new PluginSettingsError(
        "plugin_settings_unknown_key",
        `Plugin does not declare setting "${key}"`,
      );
    }
    if (field.sensitive) {
      throw new PluginSettingsError(
        "plugin_settings_sensitive_field",
        `Sensitive plugin setting "${key}" can only be set through the credential port`,
      );
    }
    if (!isPluginSettingsValueOfType(field.type, value)) {
      throw new PluginSettingsError(
        "plugin_settings_invalid_value",
        `Plugin setting "${key}" expects ${field.type}`,
      );
    }
  }
}

/** 清除只接受已声明的非敏感字段；敏感字段有单独的清除入口。 */
export function assertPluginSettingsClearKeys(
  schema: PluginSettingsSchema,
  keys: readonly string[],
): void {
  for (const key of keys) {
    const field = pluginSettingsField(schema, key);
    if (!field) {
      throw new PluginSettingsError(
        "plugin_settings_unknown_key",
        `Plugin does not declare setting "${key}"`,
      );
    }
    if (field.sensitive) {
      throw new PluginSettingsError(
        "plugin_settings_sensitive_field",
        `Sensitive plugin setting "${key}" can only be cleared through the credential port`,
      );
    }
  }
}

/** 敏感字段入口的键校验：必须是已声明且声明为 sensitive 的字段（设置与清除共用）。 */
export function assertSensitivePluginSettingKey(schema: PluginSettingsSchema, key: string): void {
  const field = pluginSettingsField(schema, key);
  if (!field) {
    throw new PluginSettingsError(
      "plugin_settings_unknown_key",
      `Plugin does not declare setting "${key}"`,
    );
  }
  if (!field.sensitive) {
    throw new PluginSettingsError(
      "plugin_settings_sensitive_field",
      `Plugin setting "${key}" is not declared sensitive`,
    );
  }
}

/** 敏感值必须是可存储的非空字符串；空值等于「不配置」，由清除入口表达。 */
export function assertSensitivePluginSettingValue(
  schema: PluginSettingsSchema,
  key: string,
  value: string,
): void {
  assertSensitivePluginSettingKey(schema, key);
  if (typeof value !== "string" || value.length === 0) {
    throw new PluginSettingsError(
      "plugin_settings_invalid_value",
      `Sensitive plugin setting "${key}" needs a non-empty value`,
    );
  }
}

/**
 * 凭据键：按插件与作用域命名空间隔离，同一字段的 User 与 Workspace 值互不覆盖。
 * Workspace 作用域必须带上宿主解析的可信工作区键（identity 优先，回退路径），
 * 否则两个工作区会共用同一条凭据。键名里只放哈希，不把本地路径写进凭据文件。
 * 值本身仍由既有凭据存储加密，这里只决定键名。
 */
export function pluginSettingsCredentialKey(input: {
  pluginId: string;
  scope: PluginSettingsScope;
  key: string;
  workspaceKey?: string;
}): string {
  if (input.scope === "user") {
    return `plugin-settings:${input.pluginId}:user:${input.key}`;
  }
  const workspaceKey = input.workspaceKey?.trim();
  if (!workspaceKey) {
    throw new PluginSettingsError(
      "plugin_settings_credential_unavailable",
      "Workspace plugin credentials need a trusted workspace key",
    );
  }
  return `plugin-settings:${input.pluginId}:workspace:${pluginSettingsWorkspaceNamespace(workspaceKey)}:${input.key}`;
}

/** 工作区命名空间：私有存储目录与凭据键共用同一个哈希口径，避免两处漂移。 */
export function pluginSettingsWorkspaceNamespace(workspaceKey: string): string {
  return createHash("sha256").update(workspaceKey).digest("hex").slice(0, 16);
}

function isStoredVersion(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function describeStoredValue(value: unknown): string {
  if (typeof value === "string") return JSON.stringify(value.slice(0, 32));
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return Array.isArray(value) ? "array" : typeof value;
}

export interface StoredPluginSettingsInspection {
  status: "ok" | "invalid";
  /** 已校验的标记版本；没打标记（存量配置）为 0。 */
  version: number;
  /** 剔除标记键后的值；`invalid` 时为空，不交出未校验的数据。 */
  values: PluginOptionValues;
  diagnostics: PluginSettingsDiagnostic[];
}

/**
 * 校验一层已存值：标记版本必须是非负安全整数，值必须是有限标量。
 *
 * 配置文件可被用户手改，端口实现也可能被测试或旧版本注入任意结构；把非标量传给插件
 * 会让 schema 类型声明失效，把 `"1"`、`1.5`、`-1` 当成版本号则会让迁移方向失真。
 */
export function inspectStoredPluginSettings(
  layer: PluginSettingsStoredLayer,
): StoredPluginSettingsInspection {
  const diagnostics: PluginSettingsDiagnostic[] = [];
  const { [PLUGIN_SETTINGS_VERSION_KEY]: marker, ...rest } = layer.values;
  let version = 0;
  if (marker !== undefined) {
    if (!isStoredVersion(marker)) {
      diagnostics.push({
        code: "plugin_settings_invalid_value",
        key: PLUGIN_SETTINGS_VERSION_KEY,
        message: `Saved plugin settings version is invalid: ${describeStoredValue(marker)}`,
      });
    } else {
      version = marker;
    }
  }
  if (layer.version !== undefined) {
    if (!isStoredVersion(layer.version) || (marker !== undefined && layer.version !== marker)) {
      diagnostics.push({
        code: "plugin_settings_invalid_value",
        key: PLUGIN_SETTINGS_VERSION_KEY,
        message: `Saved plugin settings version is inconsistent: ${describeStoredValue(layer.version)}`,
      });
    } else {
      version = layer.version;
    }
  }
  const values: PluginOptionValues = {};
  for (const [key, value] of Object.entries(rest)) {
    if (typeof value === "string" || typeof value === "boolean") {
      setOwnProperty<PluginOptionValue>(values, key, value);
      continue;
    }
    if (typeof value === "number" && Number.isFinite(value)) {
      setOwnProperty<PluginOptionValue>(values, key, value);
      continue;
    }
    diagnostics.push({
      code: "plugin_settings_invalid_value",
      key,
      message: `Saved plugin setting is not a scalar: ${key}`,
    });
  }
  if (diagnostics.length > 0) {
    return { diagnostics, status: "invalid", values: {}, version };
  }
  return { diagnostics: [], status: "ok", values, version };
}
