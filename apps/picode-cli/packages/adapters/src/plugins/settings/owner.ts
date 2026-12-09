/**
 * 插件设置与私有存储的唯一适配入口（OpenSpec `native-plugin-settings`，task 4.1）。
 *
 * ```text
 * 页面/插件动作 → Host 已解析目标（pluginId + 工作区）
 *   → owner 端口复核（authorize / deliver / commit）
 *   → 既有 plugins.options 两层（User 默认值、Workspace 覆盖）；必要时版本迁移
 *   → 敏感字段只经凭据端口（设置 / 清除 / 是否已配置）
 * 实例私有数据 → <storageRoot>/data/<pluginId>/settings-private/<scope 命名空间>
 * ```
 *
 * 不变量：
 * - 视图里敏感字段恒无 `value`，只有 `configured`；日志与回执也不带明文。
 * - 迁移是纯计算：读取与 preparation 只在内存里解释旧版本，磁盘与凭据的写入全部发生在
 *   owner 端口的提交回调里；迁移失败时原数据不动，字段一律不交出。
 * - 存量为明文的敏感值按「先写凭据、全部成功后再删明文」的顺序在提交里搬完；
 *   凭据写失败时配置文件一个字节都不改（fail closed）。
 * - 读取与写入都经 owner 端口，本模块不读授权库存，也不发 epoch。
 */
import {
  PLUGIN_SETTINGS_SCHEMA_VERSION,
  PluginSettingsError,
  type PluginPrivateStorageWriteCall,
  type PluginSettingsBatchCall,
  type PluginSettingsClearCall,
  type PluginSettingsCredentialPort,
  type PluginSettingsOwner,
  type PluginSettingsPersistencePort,
  type PluginSettingsOwnerOptions,
  type PluginSettingsReadCall,
  type PluginSettingsReceipt,
  type PluginSettingsSchema,
  type PluginSettingsScope,
  type PluginSettingsScopeRef,
  type PluginSettingsSensitiveCall,
  type PluginSettingsSensitiveClearCall,
  type PluginSettingsTarget,
  type PluginSettingsWriteCall,
} from "./contract.js";
import { migratePluginSettingsLayer } from "./migration.js";
import {
  readPrivateStorage,
  preparePrivateStorageWrite,
  writePrivateStorage,
} from "./private-storage.js";
import {
  assertPluginSettingsClearKeys,
  assertPluginSettingsValues,
  assertSensitivePluginSettingKey,
  assertSensitivePluginSettingValue,
  pluginSettingsCredentialKey,
  pluginSettingsField,
} from "./schema.js";
import { buildSettingsView, composeLayerWrite, workspaceKeyOf, type LayerState } from "./view.js";

function okReceipt(
  pluginId: string,
  scope: PluginSettingsScope,
  schemaVersion: number,
  appliedKeys: string[],
): PluginSettingsReceipt {
  return {
    appliedKeys,
    effective: "next-invocation",
    pluginId,
    schemaVersion,
    scope,
    status: "ok",
  };
}

/** 待迁进凭据存储的明文（已换成凭据键）：只允许在提交里写入，不参与任何对外投影。 */
interface SensitiveMigration {
  credentialKey: string;
  value: string;
}

/** 同一个键不能既写又清：一次提交里出现两种意图时整批拒绝，不按顺序静默取一个。 */
function assertNoConflictingBatchKeys(call: PluginSettingsBatchCall): void {
  const written = [...Object.keys(call.values), ...Object.keys(call.sensitive)];
  const cleared = [...call.clearKeys, ...call.clearSensitiveKeys];
  const conflict = written.find((key) => cleared.includes(key));
  if (conflict) {
    throw new PluginSettingsError(
      "plugin_settings_invalid_value",
      `Plugin setting "${conflict}" cannot be set and cleared in the same save`,
    );
  }
}

function appliedBatchKeys(call: PluginSettingsBatchCall): string[] {
  return [
    ...Object.keys(call.values),
    ...call.clearKeys,
    ...Object.keys(call.sensitive),
    ...call.clearSensitiveKeys,
  ];
}

export function createPluginSettingsOwner<Binding>(
  options: PluginSettingsOwnerOptions<Binding>,
): PluginSettingsOwner<Binding> {
  const authority = options.owner;
  const { onPrivateStorageCommit } = options;
  const credentials: PluginSettingsCredentialPort | undefined = options.credentials;

  function scopeRefOf(target: PluginSettingsTarget): PluginSettingsScopeRef {
    return { kind: "workspace", workspaceKey: workspaceKeyOf(target) };
  }

  /** 配置值层未装配时明确不可用：私有存储不借用这条路径，也不退回第二个配置文件。 */
  function requirePersistence(): PluginSettingsPersistencePort {
    const persistence = options.persistence;
    if (!persistence) {
      throw new PluginSettingsError(
        "plugin_settings_schema_unavailable",
        "Plugin settings persistence is not assembled for this owner",
      );
    }
    return persistence;
  }

  async function requireSchema(pluginId: string): Promise<PluginSettingsSchema> {
    const schema = await options.schema?.read(pluginId);
    if (!schema) {
      throw new PluginSettingsError(
        "plugin_settings_schema_unavailable",
        `Plugin declares no settings schema: ${pluginId}`,
      );
    }
    // 信封版本会原样写回配置文件；非安全非负整数写进去就再也解释不成任何一个版本。
    if (!Number.isSafeInteger(schema.version) || schema.version < 0) {
      throw new PluginSettingsError(
        "plugin_settings_invalid_value",
        `Plugin settings schema version is invalid: ${String(schema.version)}`,
      );
    }
    return schema;
  }

  /**
   * 读一层自己的值并在内存里跑版本迁移；这里不写盘、不碰凭据，因此可以在读取路径调用。
   * 迁移结果在下次获得授权的提交里随同一次既有原子写落盘。
   */
  async function resolveLayer(
    target: PluginSettingsTarget,
    scope: PluginSettingsScope,
    schema: PluginSettingsSchema,
  ): Promise<LayerState> {
    const layer = await requirePersistence().read({ pluginId: target.pluginId, scope });
    if (!layer) {
      return {
        clear: [],
        diagnostics: [],
        legacySecrets: [],
        migratedSet: {},
        status: "ok",
        values: {},
        version: schema.version,
      };
    }
    const result = await migratePluginSettingsLayer({
      layer,
      pluginId: target.pluginId,
      schema,
      scope,
      ...(options.migrations ? { steps: options.migrations } : {}),
    });
    if (result.status === "failed") {
      return {
        clear: [],
        diagnostics: result.diagnostics,
        legacySecrets: [],
        migratedSet: {},
        status: "failed",
        values: {},
        version: result.version,
      };
    }
    if (result.legacySecrets.length > 0 && !credentials) {
      // 没有凭据端口就不能搬，也不能退回明文：按迁移失败处理（读取 fail closed、写入被拒）。
      return {
        clear: [],
        diagnostics: [
          {
            code: "plugin_settings_migration_failed",
            message: `Saved ${scope} plugin settings hold plaintext secrets and the credential port is unavailable`,
          },
        ],
        legacySecrets: result.legacySecrets,
        migratedSet: {},
        status: "failed",
        values: {},
        version: result.version,
      };
    }
    return {
      clear: result.clear,
      diagnostics: [],
      legacySecrets: result.legacySecrets,
      migratedSet: result.set,
      status: "ok",
      values: result.values,
      version: result.version,
    };
  }

  async function buildView(call: PluginSettingsReadCall) {
    const schema = await requireSchema(call.target.pluginId);
    const userLayer = await resolveLayer(call.target, "user", schema);
    const workspaceLayer =
      call.scope === "workspace" ? await resolveLayer(call.target, "workspace", schema) : undefined;
    return buildSettingsView({
      call,
      schema,
      userLayer,
      ...(workspaceLayer ? { workspaceLayer } : {}),
      ...(credentials ? { credentials } : {}),
    });
  }

  function requireCredentials(): PluginSettingsCredentialPort {
    if (!credentials) {
      throw new PluginSettingsError(
        "plugin_settings_credential_unavailable",
        "Sensitive plugin settings need the credential port",
      );
    }
    return credentials;
  }

  /** 写路径的共同前置：先解释目标层，未通过校验时不允许在旧数据上继续写。 */
  async function prepareWriteLayer(
    target: PluginSettingsTarget,
    scope: PluginSettingsScope,
    schema: PluginSettingsSchema,
  ): Promise<LayerState> {
    const layer = await resolveLayer(target, scope, schema);
    if (layer.status === "failed") {
      // 有明文但没凭据端口：不是数据坏了，而是缺凭据能力，按此报错，绝不退回明文配置。
      if (layer.legacySecrets.length > 0) {
        throw new PluginSettingsError(
          "plugin_settings_credential_unavailable",
          "Sensitive plugin settings need the credential port",
        );
      }
      throw new PluginSettingsError(
        "plugin_settings_migration_failed",
        `Saved plugin settings cannot be migrated: ${target.pluginId}`,
      );
    }
    return layer;
  }

  function credentialKeyFor(
    target: PluginSettingsTarget,
    scope: PluginSettingsScope,
    key: string,
  ): string {
    return pluginSettingsCredentialKey({
      key,
      pluginId: target.pluginId,
      scope,
      workspaceKey: workspaceKeyOf(target),
    });
  }

  /** preparation 阶段把待迁移明文换成凭据键；此时不写任何存储。 */
  function sensitiveMigrations(
    layer: LayerState,
    target: PluginSettingsTarget,
    scope: PluginSettingsScope,
  ): SensitiveMigration[] {
    return layer.legacySecrets.map((secret) => ({
      credentialKey: credentialKeyFor(target, scope, secret.key),
      value: secret.value,
    }));
  }

  /**
   * 提交里的第一步：把存量的明文敏感值写进凭据存储。
   *
   * 凭据里已有同键值就跳过——凭据是敏感值的现行写入口，配置里的明文一定更旧；
   * 这也让「凭据写成功、配置写失败」后的重试幂等，不会用旧明文覆盖新凭据。
   * 写入失败时抛出，调用方据此不执行配置写入（明文原样保留）。
   */
  async function flushSensitiveMigrations(
    port: PluginSettingsCredentialPort | undefined,
    migrations: readonly SensitiveMigration[],
  ): Promise<void> {
    if (migrations.length === 0) return;
    if (!port) {
      throw new PluginSettingsError(
        "plugin_settings_credential_unavailable",
        "Sensitive plugin settings need the credential port",
      );
    }
    try {
      const missing: Record<string, string> = {};
      for (const migration of migrations) {
        if (await port.has(migration.credentialKey)) continue;
        missing[migration.credentialKey] = migration.value;
      }
      if (Object.keys(missing).length > 0) await port.saveMany(missing);
    } catch (error) {
      // 已存明文一条都没删：配置写入不会被执行，诊断只带键名与原因，不带值。
      throw new PluginSettingsError(
        "plugin_settings_migration_failed",
        `Unable to move saved plugin secrets into the credential store (${migrations
          .map((migration) => migration.credentialKey)
          .join(", ")})`,
        { cause: error },
      );
    }
  }

  /** 写入前的共同准备：解释该层 migration，并算出待写凭据的键。 */
  async function prepareLayerWrite(
    target: PluginSettingsTarget,
    scope: PluginSettingsScope,
    schema: PluginSettingsSchema,
  ): Promise<{
    layer: LayerState;
    migrations: SensitiveMigration[];
    port?: PluginSettingsCredentialPort;
  }> {
    const layer = await prepareWriteLayer(target, scope, schema);
    return {
      layer,
      migrations: sensitiveMigrations(layer, target, scope),
      ...(credentials ? { port: credentials } : {}),
    };
  }

  return {
    read(binding, call) {
      return authority.deliver(binding, {
        scope: scopeRefOf(call.target),
        produce: () => buildView(call),
      });
    },

    async write(binding: Binding, call: PluginSettingsWriteCall) {
      const schema = await requireSchema(call.target.pluginId);
      return authority.commit(binding, {
        scope: scopeRefOf(call.target),
        prepare: async () => {
          assertPluginSettingsValues(schema, call.values);
          return prepareLayerWrite(call.target, call.scope, schema);
        },
        write: async (prepared) => {
          await flushSensitiveMigrations(prepared.port, prepared.migrations);
          await requirePersistence().write({
            ...composeLayerWrite({ layer: prepared.layer, set: call.values, clear: [] }),
            pluginId: call.target.pluginId,
            scope: call.scope,
          });
          return okReceipt(
            call.target.pluginId,
            call.scope,
            schema.version,
            Object.keys(call.values),
          );
        },
      });
    },

    /**
     * 一次保存的整批写入。
     *
     * 值、清除与敏感字段共用一次授权提交与一次配置原子写：界面一次提交多个键时不允许拆成多次提交，
     * 否则第二次失败就会只落一半。提交前校验全部输入，任一项不合法则磁盘一个字节都不改。
     */
    async writeBatch(binding: Binding, call: PluginSettingsBatchCall) {
      const schema = await requireSchema(call.target.pluginId);
      return authority.commit(binding, {
        scope: scopeRefOf(call.target),
        prepare: async () => {
          assertPluginSettingsValues(schema, call.values);
          assertPluginSettingsClearKeys(schema, call.clearKeys);
          const sensitiveEntries = Object.entries(call.sensitive);
          for (const [key, value] of sensitiveEntries) {
            assertSensitivePluginSettingValue(schema, key, value);
          }
          for (const key of call.clearSensitiveKeys) assertSensitivePluginSettingKey(schema, key);
          assertNoConflictingBatchKeys(call);
          // 敏感字段需要凭据端口：缺失时在提交前拒绝，不退回明文配置。
          const port =
            sensitiveEntries.length > 0 || call.clearSensitiveKeys.length > 0
              ? requireCredentials()
              : credentials;
          const prepared = await prepareLayerWrite(call.target, call.scope, schema);
          return {
            ...prepared,
            ...(port ? { port } : {}),
            sensitive: sensitiveEntries.map(([key, value]) => ({
              credentialKey: credentialKeyFor(call.target, call.scope, key),
              value,
            })),
            sensitiveClearKeys: call.clearSensitiveKeys.map((key) =>
              credentialKeyFor(call.target, call.scope, key),
            ),
          };
        },
        write: async (prepared) => {
          const clearedCredentials = new Set(prepared.sensitiveClearKeys);
          // 被本批显式清除的敏感键不再迁移旧明文：清除意图优先。
          await flushSensitiveMigrations(
            prepared.port,
            prepared.migrations.filter(
              (migration) => !clearedCredentials.has(migration.credentialKey),
            ),
          );
          if (prepared.sensitive.length > 0) {
            if (!prepared.port) {
              throw new PluginSettingsError(
                "plugin_settings_credential_unavailable",
                "Sensitive plugin settings need the credential port",
              );
            }
            // 本批敏感值一次原子写：要么全落进凭据文件，要么全不落。
            await prepared.port.saveMany(
              Object.fromEntries(
                prepared.sensitive.map((entry) => [entry.credentialKey, entry.value]),
              ),
            );
          }
          if (prepared.port) {
            for (const credentialKey of prepared.sensitiveClearKeys) {
              await prepared.port.delete(credentialKey);
            }
          }
          await requirePersistence().write({
            ...composeLayerWrite({ layer: prepared.layer, set: call.values, clear: call.clearKeys }),
            pluginId: call.target.pluginId,
            scope: call.scope,
          });
          return okReceipt(
            call.target.pluginId,
            call.scope,
            schema.version,
            appliedBatchKeys(call),
          );
        },
      });
    },

    async clear(binding: Binding, call: PluginSettingsClearCall) {
      const schema = await requireSchema(call.target.pluginId);
      return authority.commit(binding, {
        scope: scopeRefOf(call.target),
        prepare: async () => {
          assertPluginSettingsClearKeys(schema, call.keys);
          return prepareLayerWrite(call.target, call.scope, schema);
        },
        write: async (prepared) => {
          await flushSensitiveMigrations(prepared.port, prepared.migrations);
          await requirePersistence().write({
            ...composeLayerWrite({ layer: prepared.layer, set: {}, clear: call.keys }),
            pluginId: call.target.pluginId,
            scope: call.scope,
          });
          return okReceipt(call.target.pluginId, call.scope, schema.version, [...call.keys]);
        },
      });
    },

    async setSensitive(binding: Binding, call: PluginSettingsSensitiveCall) {
      const schema = await requireSchema(call.target.pluginId);
      return authority.commit(binding, {
        scope: scopeRefOf(call.target),
        prepare: async () => {
          assertSensitivePluginSettingValue(schema, call.key, call.value);
          const port = requireCredentials();
          const prepared = await prepareLayerWrite(call.target, call.scope, schema);
          return {
            ...prepared,
            credentialKey: credentialKeyFor(call.target, call.scope, call.key),
            port,
          };
        },
        write: async (prepared) => {
          // 先搬完存量明文，再写本次新值：同一次保存里新值优先。
          await flushSensitiveMigrations(prepared.port, prepared.migrations);
          await prepared.port.save(prepared.credentialKey, call.value);
          // 配置写入把待迁移的明文键（以及版本标记）一起落盘，否则重填后旧明文会永远留着。
          await requirePersistence().write({
            ...composeLayerWrite({ layer: prepared.layer, set: {}, clear: [] }),
            pluginId: call.target.pluginId,
            scope: call.scope,
          });
          return okReceipt(call.target.pluginId, call.scope, schema.version, [call.key]);
        },
      });
    },

    async clearSensitive(binding: Binding, call: PluginSettingsSensitiveClearCall) {
      const schema = await requireSchema(call.target.pluginId);
      return authority.commit(binding, {
        scope: scopeRefOf(call.target),
        prepare: async () => {
          assertSensitivePluginSettingKey(schema, call.key);
          const port = requireCredentials();
          const prepared = await prepareLayerWrite(call.target, call.scope, schema);
          return {
            ...prepared,
            credentialKey: credentialKeyFor(call.target, call.scope, call.key),
            port,
          };
        },
        write: async (prepared) => {
          // 配置写入会一起删除待迁移明文，先保全非目标字段，避免清一个密钥时丢掉其余密钥。
          await flushSensitiveMigrations(
            prepared.port,
            prepared.migrations.filter(
              (migration) => migration.credentialKey !== prepared.credentialKey,
            ),
          );
          await prepared.port.delete(prepared.credentialKey);
          await requirePersistence().write({
            ...composeLayerWrite({ layer: prepared.layer, set: {}, clear: [] }),
            pluginId: call.target.pluginId,
            scope: call.scope,
          });
          return okReceipt(call.target.pluginId, call.scope, schema.version, [call.key]);
        },
      });
    },

    readPrivateStorage(binding, call) {
      return authority.deliver(binding, {
        scope: scopeRefOf(call.target),
        produce: () => readPrivateStorage({ ...call, storageRoot: options.storageRoot },()=>authority.authorize(binding,scopeRefOf(call.target))),
      });
    },

    async writePrivateStorage(binding: Binding, call: PluginPrivateStorageWriteCall) {
      return authority.commit(binding, {
        scope: scopeRefOf(call.target),
        prepare: async () => {
          preparePrivateStorageWrite(call);
          return { ...call, storageRoot: options.storageRoot };
        },
        // 排队等文件锁期间可能撤权；在锁内合并后、提交前复核同一绑定。
        write: (prepared) =>
          writePrivateStorage(
            prepared,
            () => authority.authorize(binding, scopeRefOf(prepared.target)),
            onPrivateStorageCommit,
          ),
      });
    },
  };
}

export { PLUGIN_SETTINGS_SCHEMA_VERSION };
