/**
 * 插件私有存储的 owner 侧装配：路径由目标（插件 + 工作区）推导，读写都经 owner 端口。
 *
 * 写入的读-改-写在 `updatePluginPrivateStorageDocument` 的同一把文件锁里完成，
 * 因此并发写入不会互相覆盖；读取只读当前文档。
 */
import {
  PluginSettingsError,
  type PluginPrivateStorageReceipt,
  type PluginPrivateStorageView,
  type PluginPrivateStorageWriteCall,
  type PluginSettingsOwnerOptions,
  type PluginSettingsReadCall,
  type PluginSettingsTarget,
} from "./contract.js";
import {
  assertPluginPrivateStorageValues,
  readPluginPrivateStorageDocument,
  resolvePluginPrivateStorageLocation,
  updatePluginPrivateStorageDocument,
  type PluginPrivateStorageLocation,
} from "./storage.js";
import { workspaceKeyOf } from "./view.js";

export function resolvePrivateStorageLocation(input: {
  storageRoot: string;
  target: PluginSettingsTarget;
  scope: PluginSettingsReadCall["scope"];
}): PluginPrivateStorageLocation {
  return resolvePluginPrivateStorageLocation({
    pluginId: input.target.pluginId,
    scope: input.scope,
    storageRoot: input.storageRoot,
    workspaceKey: workspaceKeyOf(input.target),
  });
}

export async function readPrivateStorage(
  input: PluginSettingsReadCall & { storageRoot: string },
): Promise<PluginPrivateStorageView> {
  return {
    pluginId: input.target.pluginId,
    scope: input.scope,
    values: await readPluginPrivateStorageDocument(
      resolvePrivateStorageLocation({
        scope: input.scope,
        storageRoot: input.storageRoot,
        target: input.target,
      }),
    ),
  };
}

function assertClearKeys(keys: readonly string[]): void {
  for (const key of keys) {
    if (typeof key !== "string" || key.length === 0) {
      throw new PluginSettingsError(
        "plugin_settings_invalid_value",
        "Plugin private storage clear keys must be non-empty strings",
      );
    }
  }
}

/** 纯校验：在 owner 端口的准备好阶段跑，非法输入不会走到提交。 */
export function preparePrivateStorageWrite(input: PluginPrivateStorageWriteCall): void {
  assertPluginPrivateStorageValues(input.values);
  assertClearKeys(input.clear ?? []);
}

export async function writePrivateStorage(
  input: PluginPrivateStorageWriteCall & { storageRoot: string },
  authorizeCommit: () => unknown,
  onCommit?: PluginSettingsOwnerOptions<unknown>["onPrivateStorageCommit"],
): Promise<PluginPrivateStorageReceipt> {
  const target = { pluginId: input.target.pluginId, workspaceKey: workspaceKeyOf(input.target) };
  await updatePluginPrivateStorageDocument(
    resolvePluginPrivateStorageLocation({
      ...target,
      scope: input.scope,
      storageRoot: input.storageRoot,
    }),
    { set: input.values, ...(input.clear ? { clear: input.clear } : {}) },
    authorizeCommit,
    input.scope === "workspace" && onCommit ? () => onCommit(target) : undefined,
  );
  return {
    appliedKeys: Object.keys(input.values),
    pluginId: input.target.pluginId,
    scope: input.scope,
    status: "ok",
  };
}
