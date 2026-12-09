/**
 * 原生插件设置与私有存储的宿主侧契约（OpenSpec `native-plugin-settings`，task 4.1）。
 *
 * 三条边界：
 * - 值仍存在既有 `plugins.options[pluginId]`（User / Workspace 两份配置文件）里：
 *   本模块不新建配置文件，也不复制一份可写状态；读/写都经既有配置持久化端口。
 * - 敏感字段不进配置值：设置、清除、状态只经凭据端口（既有 shared credential store）。
 *   页面侧永远拿不到明文，视图里只有「是否已配置」。
 * - 授权仍是 `NativePluginAuthority`：本模块只按 owner 端口复核，不自己发明授权状态。
 */
import type {
  PluginOptionValue,
  PluginOptionValues,
  PluginUserConfigOption,
} from "@picode/contracts";

/**
 * 宿主设置信封版本：`plugins.options[pluginId]` 里值结构的版本。
 * 未打标记的存量配置按 0 处理（敏感值当时以明文写在配置文件里）。
 */
export const PLUGIN_SETTINGS_SCHEMA_VERSION = 1;

/**
 * 版本标记键。与值写在同一个 options 对象里，因此迁移是一次既有原子写，
 * 不需要第二份状态文件；它不是插件声明的字段，读取时恒从字段集合里剔除。
 */
export const PLUGIN_SETTINGS_VERSION_KEY = "$settingsVersion";

/** 两种设置视图：用户默认值与工作区覆盖。 */
export const PLUGIN_SETTINGS_SCOPES = ["user", "workspace"] as const;
export type PluginSettingsScope = (typeof PLUGIN_SETTINGS_SCOPES)[number];

/** 有效值来源。`default` 来自插件清单声明的默认值。 */
export type PluginSettingsSource = "default" | "user" | "workspace";

export type PluginSettingsFieldType = "string" | "number" | "boolean" | "directory" | "file";

export interface PluginSettingsSchemaField {
  key: string;
  type: PluginSettingsFieldType;
  /** 敏感字段的值只存在凭据端口，配置值里出现同名字段按非法处理。 */
  sensitive: boolean;
  required: boolean;
  default?: PluginOptionValue;
}

export interface PluginSettingsSchema {
  pluginId: string;
  /** 宿主设置信封版本，不是插件包版本号。 */
  version: number;
  fields: PluginSettingsSchemaField[];
}

/** 插件清单 `userConfig` 的投影来源；由宿主按已解析的插件元数据注入。 */
export interface PluginSettingsSchemaSource {
  read(
    pluginId: string,
  ): Promise<PluginSettingsSchema | undefined> | PluginSettingsSchema | undefined;
}

export type PluginSettingsDiagnosticCode =
  | "plugin_settings_unknown_key"
  | "plugin_settings_invalid_value"
  | "plugin_settings_migration_failed"
  /** 已存明文敏感值还没搬进凭据存储；不是失败，但要等一次授权提交才完成。 */
  | "plugin_settings_migration_pending";

export interface PluginSettingsDiagnostic {
  code: PluginSettingsDiagnosticCode;
  message: string;
  key?: string;
}

export type PluginSettingsErrorCode =
  | "plugin_settings_schema_unavailable"
  | "plugin_settings_unknown_key"
  | "plugin_settings_invalid_value"
  | "plugin_settings_sensitive_field"
  | "plugin_settings_credential_unavailable"
  | "plugin_settings_migration_failed"
  | "plugin_settings_storage_failed";

export class PluginSettingsError extends Error {
  constructor(
    readonly code: PluginSettingsErrorCode,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "PluginSettingsError";
  }
}

/** 单个字段的对外状态：敏感字段恒不携带 `value`。 */
export interface PluginSettingsFieldState {
  key: string;
  type: PluginSettingsFieldType;
  sensitive: boolean;
  required: boolean;
  /** 非敏感字段的有效值；敏感字段恒为 undefined。 */
  value?: PluginOptionValue;
  /** 该字段当前是否有可用值；敏感字段用它表达「已配置」。 */
  configured: boolean;
  /** 有效值来源；完全没有值时缺省。 */
  source?: PluginSettingsSource;
}

export const PLUGIN_SETTINGS_VIEW_STATUSES = ["ok", "migration_failed", "unsupported"] as const;
export type PluginSettingsViewStatus = (typeof PLUGIN_SETTINGS_VIEW_STATUSES)[number];

export interface PluginSettingsView {
  pluginId: string;
  scope: PluginSettingsScope;
  schemaVersion: number;
  status: PluginSettingsViewStatus;
  /** `migration_failed` 时为空：未通过迁移校验的值一律不交给插件。 */
  fields: PluginSettingsFieldState[];
  diagnostics: PluginSettingsDiagnostic[];
}

export const PLUGIN_SETTINGS_RECEIPT_STATUSES = ["ok", "rejected", "failed"] as const;
export type PluginSettingsReceiptStatus = (typeof PLUGIN_SETTINGS_RECEIPT_STATUSES)[number];

export interface PluginSettingsReceipt {
  pluginId: string;
  scope: PluginSettingsScope;
  schemaVersion: number;
  status: PluginSettingsReceiptStatus;
  code?: PluginSettingsErrorCode;
  /** 本次实际写入的键；敏感字段不回报值，只回报键名。 */
  appliedKeys: string[];
  /**
   * 生效时机：值已落盘，运行中的插件调用仍使用它绑定时读到的值，
   * 下一次调用（或重载后的会话）才读到新值。
   */
  effective: "next-invocation";
}

/** Host 已解析的目标：`pluginId` 与工作区来自绑定，插件载荷不能自报。 */
export interface PluginSettingsTarget {
  pluginId: string;
  workspacePath: string;
  workspaceIdentity?: string;
}

/** 交给 owner 端口复核的作用域；与 `NativePluginAuthority` 的 scope 同形。 */
export interface PluginSettingsScopeRef {
  kind: "workspace";
  workspaceKey: string;
}

/**
 * owner 端口：与 `NativePluginAuthority` 的读/写复核同形，宿主装配时可直接注入。
 * 复核失败的错误原样上抛（不在这里改成插件可读文案）。
 */
export interface PluginSettingsOwnerPort<Binding> {
  authorize(binding: Binding, scope?: PluginSettingsScopeRef): unknown;
  commit<Prepared, Result>(
    binding: Binding,
    input: {
      scope?: PluginSettingsScopeRef;
      prepare: () => Promise<Prepared>;
      write: (prepared: Prepared) => Promise<Result> | Result;
    },
  ): Promise<Result>;
  deliver<T>(
    binding: Binding,
    input: { scope?: PluginSettingsScopeRef; produce: () => Promise<T> },
  ): Promise<T>;
}

/**
 * 一层配置自己的已存值（不合并其他层）。`version` 缺省表示标记键里的版本。
 * 标记键本身也在 `values` 里，两者都按「非负安全整数」校验，其余取值一律视为损坏。
 */
export interface PluginSettingsStoredLayer {
  values: PluginOptionValues;
  version?: number;
}

/**
 * 既有插件配置持久化端口：User / Workspace 两层各自的 `plugins.options[pluginId]`。
 * 实现在 `persistence.ts`，落盘仍走既有配置文件适配器的原子写。
 */
export interface PluginSettingsPersistencePort {
  read(input: {
    pluginId: string;
    scope: PluginSettingsScope;
  }): Promise<PluginSettingsStoredLayer | undefined>;
  write(input: {
    pluginId: string;
    scope: PluginSettingsScope;
    set: PluginOptionValues;
    clear: readonly string[];
  }): Promise<void>;
}

/**
 * 既有凭据端口（shared credential store）：只暴露存在性、写入与删除。
 * 这里刻意没有「读回明文」的方法：设置面不需要，页面更不允许。
 * 迁移步骤拿不到这个端口（步骤是纯函数），明文迁移的写入只发生在授权提交里。
 */
export interface PluginSettingsCredentialPort {
  has(key: string): Promise<boolean>;
  save(key: string, value: string): Promise<void>;
  /** 一层待迁移的明文一次性写入：要么全部落进凭据文件，要么全都不落。 */
  saveMany(entries: Record<string, string>): Promise<void>;
  delete(key: string): Promise<void>;
}

export type PluginSettingsValueMap = Record<string, PluginOptionValue>;

export interface PluginSettingsReadCall {
  target: PluginSettingsTarget;
  scope: PluginSettingsScope;
}

export interface PluginSettingsWriteCall {
  target: PluginSettingsTarget;
  scope: PluginSettingsScope;
  values: PluginSettingsValueMap;
}

export interface PluginSettingsClearCall {
  target: PluginSettingsTarget;
  scope: PluginSettingsScope;
  keys: readonly string[];
}

/** 敏感字段只接受设置/清除，没有回读入口。 */
export interface PluginSettingsSensitiveCall {
  target: PluginSettingsTarget;
  scope: PluginSettingsScope;
  key: string;
  value: string;
}

/**
 * 一次保存的完整输入：界面一次提交的多个键（含同时清除的键与敏感字段）在同一次提交里落盘。
 * 拆成多次提交会让「一次保存」因为界面形状而只落一半，因此宿主必须提供这个整批入口。
 * 同一个键不允许同时出现「写入」与「清除」两种意图（提交前拒绝，不按顺序静默取一个）。
 */
export interface PluginSettingsBatchCall {
  target: PluginSettingsTarget;
  scope: PluginSettingsScope;
  /** 非敏感字段的写入值。 */
  values: PluginSettingsValueMap;
  /** 非敏感字段的清除键；清除后回退到默认值或上层。 */
  clearKeys: readonly string[];
  /** 声明为 sensitive 的字段：值只进凭据端口。 */
  sensitive: Readonly<Record<string, string>>;
  /** 声明为 sensitive 的字段清除键：只删凭据。 */
  clearSensitiveKeys: readonly string[];
}

export interface PluginSettingsSensitiveClearCall {
  target: PluginSettingsTarget;
  scope: PluginSettingsScope;
  key: string;
}

/** 插件私有存储：按插件与作用域命名空间隔离，只有自己的插件能读写。 */
export interface PluginPrivateStorageView {
  revision?: string;
  pluginId: string;
  scope: PluginSettingsScope;
  values: PluginSettingsValueMap;
}

export interface PluginPrivateStorageWriteCall {
  version?:2;
  expectedRevision?:string;
  target: PluginSettingsTarget;
  scope: PluginSettingsScope;
  values: PluginSettingsValueMap;
  clear?: readonly string[];
}

export interface PluginPrivateStorageReceipt {
  revision?:string;
  pluginId: string;
  scope: PluginSettingsScope;
  status: PluginSettingsReceiptStatus | "conflict";
  code?: PluginSettingsErrorCode;
  appliedKeys: string[];
}

export interface PluginSettingsOwner<Binding> {
  read(binding: Binding, call: PluginSettingsReadCall): Promise<PluginSettingsView>;
  write(binding: Binding, call: PluginSettingsWriteCall): Promise<PluginSettingsReceipt>;
  /** 一次保存的整批写入：值、清除、敏感字段写入与清除共用一次授权提交。 */
  writeBatch(binding: Binding, call: PluginSettingsBatchCall): Promise<PluginSettingsReceipt>;
  clear(binding: Binding, call: PluginSettingsClearCall): Promise<PluginSettingsReceipt>;
  setSensitive(binding: Binding, call: PluginSettingsSensitiveCall): Promise<PluginSettingsReceipt>;
  clearSensitive(
    binding: Binding,
    call: PluginSettingsSensitiveClearCall,
  ): Promise<PluginSettingsReceipt>;
  readPrivateStorage(
    binding: Binding,
    call: PluginSettingsReadCall & {version?:2},
  ): Promise<PluginPrivateStorageView>;
  writePrivateStorage(
    binding: Binding,
    call: PluginPrivateStorageWriteCall,
  ): Promise<PluginPrivateStorageReceipt>;
}

export interface PluginPrivateStorageCommit {
  readonly pluginId: string;
  readonly workspaceKey: string;
}

export interface PluginSettingsOwnerOptions<Binding> {
  /**
   * 配置值层：缺省时本 owner 只提供私有存储。私有存储按自己的命名空间读写，
   * 不读也不写 `plugins.options`，因此 runner 侧装配不需要配置持久化端口。
   */
  persistence?: PluginSettingsPersistencePort;
  owner: PluginSettingsOwnerPort<Binding>;
  /** 清单 `userConfig` 投影：缺省时配置值/敏感字段路径按「schema 不可用」失败。 */
  schema?: PluginSettingsSchemaSource;
  /** 私有存储命名空间根：与既有 `<storageRoot>/data/<pluginId>` 同一个 storageRoot。 */
  storageRoot: string;
  /**
   * 仅供受信 Host 装配。工作区私有文档原子替换后、释放文件锁前同步调用；
   * 发布器须在回调内同步分配 revision，不在锁内等待投递。通知失败不影响提交结果。
   */
  onPrivateStorageCommit?: (commit: PluginPrivateStorageCommit) => void | Promise<void>;
  /** 缺省时敏感字段一律不可用（不发明加密，也不退回明文）。 */
  credentials?: PluginSettingsCredentialPort;
  /** 宿主注册的迁移步骤；缺步骤且版本落后按迁移失败处理。 */
  migrations?: readonly PluginSettingsMigrationStep[];
}

/**
 * 一次版本迁移：把 `from` 版本的已存值转成 `to` 版本。
 *
 * 必须是纯函数：只转换已存值，不做任何 IO。读取路径会在内存里跑迁移，落盘只发生在
 * owner 端口的授权提交里；拿到第二个存储（凭据、网络）的迁移无法与配置文件写入一起
 * 原子提交，宿主也不会把它放进读取或准备阶段。
 * 抛错即「无法迁移」，磁盘上的原数据保持不变。
 *
 * 敏感明文不经过步骤：管线的「声明为 sensitive 的明文一律不进配置值」是版本无关的不变量，
 * 由 `migratePluginSettingsLayer` 在跑步骤之前剥离成待迁移秘密。
 */
export interface PluginSettingsMigrationStep {
  from: number;
  to: number;
  migrate(input: {
    pluginId: string;
    scope: PluginSettingsScope;
    schema: PluginSettingsSchema;
    values: PluginOptionValues;
  }): Promise<PluginOptionValues> | PluginOptionValues;
}

/** 插件清单 `userConfig` → 设置 schema（不含敏感值，只含声明与默认值）。 */
export type PluginUserConfigDeclarations = Record<string, PluginUserConfigOption>;

/**
 * 一层里待迁移的明文敏感值。
 *
 * `value` 是明文：只允许交给授权提交里的凭据写入，绝不允许进配置值、视图、诊断、回执、
 * 日志或错误消息。对外只报 `key`。
 */
export interface PluginSettingsLegacySecret {
  key: string;
  value: string;
}
