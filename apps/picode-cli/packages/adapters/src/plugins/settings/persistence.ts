/**
 * 既有插件配置持久化端口的实现：读经 `createConfig` 现有的 User / Workspace 两层，
 * 写经既有 `updatePluginOptionsInFileConfig`（临时文件 + rename 的原子写）。
 *
 * 本文件不新增配置文件、不新增键空间：设置值仍然是 `plugins.options[pluginId]`。
 */
import { join } from "node:path";
import { ensureAppDataDir } from "@picode/shared/node";
import type { PluginOptionValues } from "@picode/contracts";
import { createConfig, type ConfigResult } from "../../config/config-factory.js";
import {
  getDefaultConfigPath,
  updatePluginOptionsInFileConfig,
} from "../../config/file-config.adapter.js";
import type {
  PluginSettingsPersistencePort,
  PluginSettingsScope,
  PluginSettingsStoredLayer,
} from "./contract.js";
import { setOwnProperty } from "./own-property.js";

export interface FilePluginSettingsPersistenceOptions {
  env?: Record<string, string | undefined>;
  workingDirectory: string;
  userConfigPath?: string;
  /** 显式发现的项目配置文件（读取用）。 */
  projectConfigPath?: string;
  /** Workspace 写入目标；缺省按既有产品规则落在 `<workspace>/.PiCode/config.json`。 */
  workspaceConfigPath?: string;
}

function createConfigFor(
  options: FilePluginSettingsPersistenceOptions,
  scope: PluginSettingsScope,
): ConfigResult {
  // 设置读写只要 `plugins.options`：跳过 Pi MCP 文件迁移，读取不会在 cwd 里建 `.pi`。
  const base = {
    ...(options.env ? { env: options.env } : {}),
    ...(options.userConfigPath ? { userConfigPath: options.userConfigPath } : {}),
    skipPiMcpMigration: true,
  };
  // User 视图不能带上工作区：否则 Workspace 覆盖会被投影成 User 当前值。
  if (scope === "user") return createConfig(base);
  // 读与写必须看同一个文件：自定义写入目标同时作为显式项目配置读出。
  const projectConfigPath = options.projectConfigPath ?? options.workspaceConfigPath;
  return createConfig({
    ...base,
    ...(projectConfigPath ? { projectConfigPath } : {}),
    workingDirectory: options.workingDirectory,
  });
}

/**
 * 取「该层自己写的值」：合并结果里按 `sources.plugins.options` 的逐键来源过滤，
 * 因此 Workspace 层读不到 User 的值，User 层也拿不到 Workspace 覆盖。
 */
function readLayer(
  configResult: ConfigResult,
  pluginId: string,
  scope: PluginSettingsScope,
): PluginSettingsStoredLayer | undefined {
  const merged = configResult.config.plugins.options[pluginId];
  if (!merged) return undefined;
  const sources = configResult.sources.plugins.options[pluginId] ?? {};
  const values: PluginOptionValues = {};
  let hasValues = false;
  for (const [key, value] of Object.entries(merged)) {
    if (sources[key] !== scope) continue;
    setOwnProperty(values, key, value);
    hasValues = true;
  }
  return hasValues ? { values } : undefined;
}

export function createFilePluginSettingsPersistence(
  options: FilePluginSettingsPersistenceOptions,
): PluginSettingsPersistencePort {
  const workspaceConfigPath = (): string =>
    options.workspaceConfigPath ?? join(ensureAppDataDir(options.workingDirectory), "config.json");
  // 用户配置文件路径只靠既有路径规则解析，不为一次写入去加载整份配置。
  const userConfigPath = (): string => options.userConfigPath ?? getDefaultConfigPath();

  return {
    async read(input) {
      const configResult = createConfigFor(options, input.scope);
      return readLayer(configResult, input.pluginId, input.scope);
    },

    async write(input) {
      const path = input.scope === "user" ? userConfigPath() : workspaceConfigPath();
      await updatePluginOptionsInFileConfig(path, input.pluginId, input.set, [...input.clear]);
    },
  };
}
