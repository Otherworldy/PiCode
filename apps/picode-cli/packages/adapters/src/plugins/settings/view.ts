/**
 * 设置视图装配：把两层已解释的值与凭据状态投影成对外字段。
 *
 * 只做投影，不读写文件、不迁移；迁移结果由 owner 在内存里算好后传进来。
 */
import type { PluginOptionValues } from "@picode/contracts";
import {
  PLUGIN_SETTINGS_VERSION_KEY,
  type PluginSettingsCredentialPort,
  type PluginSettingsFieldState,
  type PluginSettingsLegacySecret,
  type PluginSettingsReadCall,
  type PluginSettingsSchema,
  type PluginSettingsScope,
  type PluginSettingsTarget,
  type PluginSettingsView,
} from "./contract.js";
import { setOwnProperty } from "./own-property.js";
import {
  isPluginSettingsValueOfType,
  pluginSettingsCredentialKey,
  pluginSettingsField,
} from "./schema.js";

/** 一层已解释的结果：读取路径只在内存里算出来，落盘发生在授权提交里。 */
export interface LayerState {
  status: "ok" | "failed";
  version: number;
  /** 迁移后的值（不含版本标记键与明文敏感值）；失败时为空。 */
  values: PluginOptionValues;
  /** 迁移真正新增或改写的键（提交时写回）。 */
  migratedSet: PluginOptionValues;
  /** 迁移要求删除的键（在下次获得授权的提交里落盘）。 */
  clear: string[];
  /** 待搬进凭据存储的明文敏感值：只能用于授权提交里的凭据写入。 */
  legacySecrets: PluginSettingsLegacySecret[];
  diagnostics: PluginSettingsView["diagnostics"];
}

export function workspaceKeyOf(target: PluginSettingsTarget): string {
  return target.workspaceIdentity?.trim() || target.workspacePath;
}

/**
 * 组装一次配置文件写入：先带上迁移结果，再叠本次输入，最后统一应用删除集合。
 * 版本标记键不进删除集合，否则一次 clear 会把信封版本一起抹掉。
 */
export function composeLayerWrite(input: {
  layer: LayerState;
  set: PluginOptionValues;
  clear: readonly string[];
}): { set: PluginOptionValues; clear: string[] } {
  const clear = new Set<string>([...input.layer.clear, ...input.clear]);
  clear.delete(PLUGIN_SETTINGS_VERSION_KEY);
  // 本次显式写入的值优先于迁移的删除集合，否则用户重填的字段会被同一次提交抹掉。
  for (const key of Object.keys(input.set)) clear.delete(key);
  const set: PluginOptionValues = { ...input.layer.migratedSet, ...input.set };
  for (const key of clear) delete set[key];
  set[PLUGIN_SETTINGS_VERSION_KEY] = input.layer.version;
  return { clear: [...clear], set };
}

async function sensitiveFieldState(input: {
  field: PluginSettingsSchema["fields"][number];
  credentials?: PluginSettingsCredentialPort;
  pluginId: string;
  scope: PluginSettingsScope;
  workspaceKey: string;
}): Promise<PluginSettingsFieldState> {
  const base = {
    key: input.field.key,
    required: input.field.required,
    sensitive: true,
    type: input.field.type,
  };
  if (!input.credentials) return { ...base, configured: false };
  const workspaceConfigured =
    input.scope === "workspace"
      ? await input.credentials.has(
          pluginSettingsCredentialKey({
            key: input.field.key,
            pluginId: input.pluginId,
            scope: "workspace",
            workspaceKey: input.workspaceKey,
          }),
        )
      : false;
  const userConfigured = await input.credentials.has(
    pluginSettingsCredentialKey({ key: input.field.key, pluginId: input.pluginId, scope: "user" }),
  );
  return {
    ...base,
    configured: workspaceConfigured || userConfigured,
    ...(workspaceConfigured
      ? { source: "workspace" as const }
      : userConfigured
        ? { source: "user" as const }
        : {}),
  };
}

function plainFieldState(input: {
  field: PluginSettingsSchema["fields"][number];
  scope: PluginSettingsScope;
  userValues: PluginOptionValues;
  workspaceValues: PluginOptionValues;
}): PluginSettingsFieldState {
  // 设置键可以与原型成员同名，只有配置层的自有属性代表已保存值。
  const key = input.field.key;
  const workspaceValue = input.scope === "workspace" && Object.hasOwn(input.workspaceValues, key)
    ? input.workspaceValues[key]
    : undefined;
  const userValue = Object.hasOwn(input.userValues, key) ? input.userValues[key] : undefined;
  const value = workspaceValue ?? userValue ?? input.field.default;
  const source =
    workspaceValue !== undefined
      ? ("workspace" as const)
      : userValue !== undefined
        ? ("user" as const)
        : input.field.default !== undefined
          ? ("default" as const)
          : undefined;
  return {
    configured: value !== undefined,
    key: input.field.key,
    required: input.field.required,
    sensitive: false,
    type: input.field.type,
    ...(value !== undefined ? { value } : {}),
    ...(source ? { source } : {}),
  };
}

/** 声明过但持错类型的已存值不交出；敏感字段的明文残留同样只报告、不当作配置值。 */
function usableValues(
  schema: PluginSettingsSchema,
  values: PluginOptionValues,
  diagnostics: PluginSettingsView["diagnostics"],
  scope: PluginSettingsScope,
): PluginOptionValues {
  const usable: PluginOptionValues = {};
  for (const [key, value] of Object.entries(values)) {
    const field = pluginSettingsField(schema, key);
    // 未声明的键由 unknown_key 诊断处理。
    if (!field) continue;
    if (field.sensitive) {
      diagnostics.push({
        code: "plugin_settings_invalid_value",
        key,
        message: `Saved ${scope} plugin setting is declared sensitive and is ignored: ${key}`,
      });
      continue;
    }
    if (isPluginSettingsValueOfType(field.type, value)) {
      setOwnProperty(usable, key, value);
      continue;
    }
    diagnostics.push({
      code: "plugin_settings_invalid_value",
      key,
      message: `Saved ${scope} plugin setting has the wrong type: ${key}`,
    });
  }
  return usable;
}

export async function buildSettingsView(input: {
  call: PluginSettingsReadCall;
  schema: PluginSettingsSchema;
  userLayer: LayerState;
  workspaceLayer?: LayerState;
  credentials?: PluginSettingsCredentialPort;
}): Promise<PluginSettingsView> {
  const pluginId = input.call.target.pluginId;
  const layers: Array<{ layer: LayerState; scope: PluginSettingsScope }> = [
    { layer: input.userLayer, scope: "user" },
  ];
  if (input.workspaceLayer) layers.push({ layer: input.workspaceLayer, scope: "workspace" });
  const diagnostics = [
    ...input.userLayer.diagnostics,
    ...(input.workspaceLayer?.diagnostics ?? []),
  ];
  if (layers.some(({ layer }) => layer.status === "failed")) {
    // 未通过校验的值一律不交出：字段为空、状态是 migration_failed。
    return {
      diagnostics,
      fields: [],
      pluginId,
      schemaVersion: input.schema.version,
      scope: input.call.scope,
      status: "migration_failed",
    };
  }
  const pending = layers.flatMap(({ layer, scope }) =>
    layer.legacySecrets.map((secret) => ({ key: secret.key, scope })),
  );
  if (pending.length > 0) {
    // 待迁移的明文还没有进凭据存储：读取路径不写盘，也不把未完成迁移的值当配置值交出。
    return {
      diagnostics: [
        ...diagnostics,
        ...pending.map(({ key, scope }) => ({
          code: "plugin_settings_migration_pending" as const,
          key,
          message: `Saved ${scope} plugin setting is a plaintext secret and moves to the credential store on the next authorized save: ${key}`,
        })),
      ],
      fields: [],
      pluginId,
      schemaVersion: input.schema.version,
      scope: input.call.scope,
      status: "migration_failed",
    };
  }
  const storedDiagnostics: PluginSettingsView["diagnostics"] = [];
  const userValues = usableValues(input.schema, input.userLayer.values, storedDiagnostics, "user");
  const workspaceValues = usableValues(
    input.schema,
    input.workspaceLayer?.values ?? {},
    storedDiagnostics,
    "workspace",
  );
  const unknown = new Set<string>();
  for (const values of [input.userLayer.values, input.workspaceLayer?.values ?? {}]) {
    for (const key of Object.keys(values)) {
      if (!pluginSettingsField(input.schema, key)) unknown.add(key);
    }
  }
  const workspaceKey = workspaceKeyOf(input.call.target);
  const fields: PluginSettingsFieldState[] = [];
  for (const field of input.schema.fields) {
    fields.push(
      field.sensitive
        ? await sensitiveFieldState({
            credentials: input.credentials,
            field,
            pluginId,
            scope: input.call.scope,
            workspaceKey,
          })
        : plainFieldState({ field, scope: input.call.scope, userValues, workspaceValues }),
    );
  }
  return {
    diagnostics: [
      ...diagnostics,
      ...storedDiagnostics,
      ...[...unknown].map((key) => ({
        code: "plugin_settings_unknown_key" as const,
        key,
        message: `Saved plugin setting is no longer declared: ${key}`,
      })),
    ],
    fields,
    pluginId,
    schemaVersion: input.schema.version,
    scope: input.call.scope,
    status: "ok",
  };
}
