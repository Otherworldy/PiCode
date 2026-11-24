/**
 * 版本迁移：配置值带宿主信封版本，落后时按注册步骤迁移；任何一步失败都保留原数据。
 *
 * 迁移是纯计算：只返回「应当写入什么」，不碰文件、不碰凭据。落盘由调用方在 owner 端口的
 * 授权提交里用既有原子写一次完成，因此读取与准备阶段不会留下副作用，失败时文件不变。
 *
 * 敏感明文与版本无关：声明为 `sensitive` 的已存明文串一律从「可用值」里剥离成待迁移秘密，
 * 由授权提交先写凭据、成功后再删明文。剥离发生在跑版本步骤之前，所以 v0 存量配置与
 * 手改回 v1 的明文走同一条路径。
 */
import type { PluginOptionValues } from "@picode/contracts";
import {
  PLUGIN_SETTINGS_SCHEMA_VERSION,
  type PluginSettingsDiagnostic,
  type PluginSettingsLegacySecret,
  type PluginSettingsMigrationStep,
  type PluginSettingsSchema,
  type PluginSettingsScope,
  type PluginSettingsStoredLayer,
} from "./contract.js";
import { setOwnProperty } from "./own-property.js";
import { inspectStoredPluginSettings } from "./schema.js";

/**
 * v1 信封的唯一规则是「敏感值不再留在配置文件里」，而这条规则由管线的明文剥离无条件执行，
 * 因此 0 → 1 这一步只声明版本升级，不改写任何值。存量未打标记的层按 0 处理。
 */
export const PLUGIN_SETTINGS_ENVELOPE_V1_MIGRATION: PluginSettingsMigrationStep = {
  from: 0,
  to: 1,
  migrate(input) {
    return input.values;
  },
};

export const PLUGIN_SETTINGS_DEFAULT_MIGRATIONS: readonly PluginSettingsMigrationStep[] = [
  PLUGIN_SETTINGS_ENVELOPE_V1_MIGRATION,
];

export const PLUGIN_SETTINGS_MIGRATION_STATUSES = ["unchanged", "migrated", "failed"] as const;
export type PluginSettingsMigrationStatus = (typeof PLUGIN_SETTINGS_MIGRATION_STATUSES)[number];

export interface PluginSettingsLayerMigrationResult {
  status: PluginSettingsMigrationStatus;
  /** 迁移后可用的信封版本；失败时仍是原版本。 */
  version: number;
  /** 可用的值集合（不含版本标记键与明文敏感值）；失败时为空——未校验的结果不交给任何人。 */
  values: PluginOptionValues;
  /** 迁移新增或改写的键（落盘时要写的部分，不重复写未变的值）。 */
  set: PluginOptionValues;
  /** 迁移后要从该层删掉的键（含被搬走的明文敏感键）。 */
  clear: string[];
  /** 待迁进凭据存储的明文敏感值；只能用于授权提交里的凭据写入，不参与任何对外投影。 */
  legacySecrets: PluginSettingsLegacySecret[];
  diagnostics: PluginSettingsDiagnostic[];
}

function failure(
  version: number,
  diagnostics: PluginSettingsDiagnostic[],
): PluginSettingsLayerMigrationResult {
  return {
    clear: [],
    diagnostics,
    legacySecrets: [],
    set: {},
    status: "failed",
    values: {},
    version,
  };
}

function isPersistableScalar(value: unknown): boolean {
  return (
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

export interface LegacySensitiveSplit {
  /** 剥离明文敏感值后的可用值。 */
  values: PluginOptionValues;
  /** 待迁移进凭据存储的明文串（只含非空字符串）。 */
  secrets: PluginSettingsLegacySecret[];
  /** 要从该层删除的键：被搬走的明文，以及空字符串（等价于未配置，不写凭据）。 */
  cleared: string[];
}

/**
 * 把声明为敏感字段的已存明文从可用值里剥离。
 *
 * - 非空字符串是待迁移秘密：从值集合移出，交授权提交先写凭据再删配置。
 * - 空字符串不构成秘密（等价于「未配置」）：只从配置删除，不写凭据。
 * - 非字符串（类型不符）无法表达为凭据值：留在原位，继续由视图按「不交出」处理。
 */
export function splitLegacySensitiveValues(
  schema: PluginSettingsSchema,
  values: PluginOptionValues,
): LegacySensitiveSplit {
  const remaining: PluginOptionValues = { ...values };
  const secrets: PluginSettingsLegacySecret[] = [];
  const cleared: string[] = [];
  for (const field of schema.fields) {
    if (!field.sensitive) continue;
    const value = values[field.key];
    if (typeof value !== "string") continue;
    delete remaining[field.key];
    cleared.push(field.key);
    if (value.length > 0) secrets.push({ key: field.key, value });
  }
  return { cleared, secrets, values: remaining };
}

/**
 * 迁移一层已存值。返回 `failed` 时磁盘上的原数据保持不变，调用方也不得使用任何结果。
 * 返回的 `legacySecrets` 是明文：调用方只允许把它交给授权提交里的凭据写入。
 */
export async function migratePluginSettingsLayer(input: {
  pluginId: string;
  scope: PluginSettingsScope;
  schema: PluginSettingsSchema;
  layer: PluginSettingsStoredLayer;
  steps?: readonly PluginSettingsMigrationStep[];
}): Promise<PluginSettingsLayerMigrationResult> {
  const inspection = inspectStoredPluginSettings(input.layer);
  if (inspection.status === "invalid") {
    // 损坏的标记或非标量值不能当成任何一个版本继续使用，也不能覆盖原数据。
    return failure(inspection.version, inspection.diagnostics);
  }
  const storedVersion = inspection.version;
  const original = inspection.values;
  const targetVersion = input.schema.version;
  const extraction = splitLegacySensitiveValues(input.schema, original);
  const clear = new Set<string>(extraction.cleared);
  let values: PluginOptionValues = extraction.values;

  if (storedVersion === targetVersion) {
    if (extraction.secrets.length === 0 && clear.size === 0) {
      return {
        clear: [],
        diagnostics: [],
        legacySecrets: [],
        set: {},
        status: "unchanged",
        values,
        version: storedVersion,
      };
    }
    // 版本已经是当前版本，但层里还有待搬走的明文敏感值：按迁移处理，落盘去掉它们。
    return {
      clear: [...clear],
      diagnostics: [],
      legacySecrets: extraction.secrets,
      set: {},
      status: "migrated",
      values,
      version: storedVersion,
    };
  }
  if (storedVersion > targetVersion) {
    return failure(storedVersion, [
      {
        code: "plugin_settings_migration_failed",
        message: `Saved plugin settings are newer (${storedVersion}) than the host schema (${targetVersion})`,
      },
    ]);
  }

  const steps = input.steps ?? PLUGIN_SETTINGS_DEFAULT_MIGRATIONS;
  let current = storedVersion;
  while (current < targetVersion) {
    const step = steps.find((candidate) => candidate.from === current);
    if (!step || step.to <= current) {
      return failure(storedVersion, [
        {
          code: "plugin_settings_migration_failed",
          message: `No plugin settings migration from version ${current}`,
        },
      ]);
    }
    const before = new Set(Object.keys(values));
    let migrated: PluginOptionValues;
    try {
      migrated = await step.migrate({
        pluginId: input.pluginId,
        scope: input.scope,
        schema: input.schema,
        values,
      });
    } catch (error) {
      // 迁移失败：原数据不变，诊断带出原因，调用方据此禁止使用未校验结果。
      return failure(storedVersion, [
        {
          code: "plugin_settings_migration_failed",
          message: error instanceof Error ? error.message : String(error),
        },
      ]);
    }
    for (const key of before) {
      if (migrated[key] === undefined) clear.add(key);
    }
    values = { ...migrated };
    current = step.to;
  }

  // 步骤链必须恰好到达当前 schema 版本：`to` 越过 schema 时，若把中间版本写进信封，
  // 下一次读取会按「已存版本比宿主 schema 新」永久失败，因此这里整体按迁移失败处理。
  if (current !== targetVersion) {
    return failure(storedVersion, [
      {
        code: "plugin_settings_migration_failed",
        message: `Plugin settings migration stopped at version ${current} instead of the host schema ${targetVersion}`,
      },
    ]);
  }

  const set: PluginOptionValues = {};
  for (const [key, value] of Object.entries(values)) {
    // 迁移输出也会落盘：非标量结果只能是 bug，不能写回配置文件。
    if (!isPersistableScalar(value)) {
      return failure(storedVersion, [
        {
          code: "plugin_settings_invalid_value",
          key,
          message: `Plugin settings migration produced a non-scalar value: ${key}`,
        },
      ]);
    }
    if (original[key] !== value) setOwnProperty(set, key, value);
  }
  return {
    clear: [...clear],
    diagnostics: [],
    legacySecrets: extraction.secrets,
    set,
    status: "migrated",
    values,
    version: current,
  };
}

/**
 * 迁移结果与当前 schema 版本一致、并且没有待搬走的明文敏感值时才可用；
 * 供 owner 判断是否交出字段、是否允许写入。
 */
export function isMigratedPluginSettingsUsable(
  result: PluginSettingsLayerMigrationResult,
  schema: PluginSettingsSchema,
): boolean {
  return (
    result.status !== "failed" &&
    result.version === schema.version &&
    result.legacySecrets.length === 0
  );
}

export { PLUGIN_SETTINGS_SCHEMA_VERSION };
