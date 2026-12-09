/**
 * 插件私有存储命名空间：`<storageRoot>/data/<pluginId>/settings-private/<scope 命名空间>`。
 *
 * 与既有 `ZCODE_PLUGIN_DATA`（`<storageRoot>/data/<pluginId>`）同一个根，只是再按作用域分仓：
 * 同一插件的 User 值与不同工作区的值互不可见，别的插件也没有通向这里的路径。
 * 文档是单个 JSON（原子写、有界），宿主不解析插件语义。
 */
import {createHash,randomUUID} from "node:crypto";
import {isDeepStrictEqual} from "node:util";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { atomicWritePrivateTextFile, withFileLock } from "@picode/shared/node";
import type { PluginOptionValue, PluginOptionValues } from "@picode/contracts";
import { sanitizePluginId } from "../helpers.js";
import {
  PluginSettingsError,
  type PluginSettingsScope,
  type PluginSettingsValueMap,
} from "./contract.js";
import { setOwnProperty } from "./own-property.js";
import { pluginSettingsWorkspaceNamespace } from "./schema.js";

export const PLUGIN_PRIVATE_STORAGE_MAX_KEYS = 64;
export const PLUGIN_PRIVATE_STORAGE_MAX_KEY_LENGTH = 128;
export const PLUGIN_PRIVATE_STORAGE_MAX_VALUE_LENGTH = 4096;
export const PLUGIN_PRIVATE_STORAGE_MAX_BYTES = 64 * 1024;
export const PLUGIN_PRIVATE_STORAGE_FILE = "values.json";

export interface PluginPrivateStorageLocation {
  root: string;
  documentPath: string;
}

function workspaceNamespace(workspaceKey: string): string {
  return `workspace-${pluginSettingsWorkspaceNamespace(workspaceKey)}`;
}

/** 纯路径推导：不读盘，供 owner 与测试共用同一口径。 */
export function resolvePluginPrivateStorageLocation(input: {
  storageRoot: string;
  pluginId: string;
  scope: PluginSettingsScope;
  workspaceKey: string;
}): PluginPrivateStorageLocation {
  const root = join(
    input.storageRoot,
    "data",
    sanitizePluginId(input.pluginId),
    "settings-private",
    input.scope === "user" ? "user" : workspaceNamespace(input.workspaceKey),
  );
  return { documentPath: join(root, PLUGIN_PRIVATE_STORAGE_FILE), root };
}

export function assertPluginPrivateStorageValues(values: PluginSettingsValueMap): void {
  const entries = Object.entries(values);
  if (entries.length > PLUGIN_PRIVATE_STORAGE_MAX_KEYS) {
    throw new PluginSettingsError(
      "plugin_settings_invalid_value",
      `Plugin private storage accepts at most ${PLUGIN_PRIVATE_STORAGE_MAX_KEYS} keys`,
    );
  }
  for (const [key, value] of entries) {
    if (key.length === 0 || key.length > PLUGIN_PRIVATE_STORAGE_MAX_KEY_LENGTH) {
      throw new PluginSettingsError(
        "plugin_settings_invalid_value",
        `Plugin private storage key length is out of range: ${key.slice(0, 32)}`,
      );
    }
    if (typeof value === "string" && value.length > PLUGIN_PRIVATE_STORAGE_MAX_VALUE_LENGTH) {
      throw new PluginSettingsError(
        "plugin_settings_invalid_value",
        `Plugin private storage value is too long: ${key}`,
      );
    }
    if (!["string", "number", "boolean"].includes(typeof value)) {
      throw new PluginSettingsError(
        "plugin_settings_invalid_value",
        `Plugin private storage accepts scalars only: ${key}`,
      );
    }
  }
  if (Buffer.byteLength(JSON.stringify(values), "utf8") > PLUGIN_PRIVATE_STORAGE_MAX_BYTES) {
    throw new PluginSettingsError(
      "plugin_settings_invalid_value",
      "Plugin private storage document is too large",
    );
  }
}

interface PrivateSnapshot { values:PluginOptionValues; token?:string }
function parseStorageDocument(
  raw: string,
  location: PluginPrivateStorageLocation,
): PrivateSnapshot {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new PluginSettingsError(
      "plugin_settings_storage_failed",
      `Plugin private storage is not valid JSON: ${location.documentPath}`,
    );
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new PluginSettingsError(
      "plugin_settings_storage_failed",
      `Plugin private storage must be an object: ${location.documentPath}`,
    );
  }
  // 旧格式的所有合法值都是标量；只有嵌套对象可以无歧义地区分新信封。
  let token:string|undefined;
  if("values" in parsed && typeof parsed.values==="object" && parsed.values!==null && !Array.isArray(parsed.values)){
    const envelope=parsed as Record<string,unknown>;
    if(envelope.format!==2||typeof envelope.token!=="string"||!/^[a-f0-9-]{36}$/u.test(envelope.token)||Object.keys(envelope).length!==3)
      throw new PluginSettingsError("plugin_settings_storage_failed","Invalid versioned private document");
    token=envelope.token;
    parsed=envelope.values;
  }
  const values: PluginOptionValues = {};
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof value === "string" || typeof value === "boolean") {
      setOwnProperty<PluginOptionValue>(values, key, value);
      continue;
    }
    if (typeof value === "number" && Number.isFinite(value)) {
      setOwnProperty<PluginOptionValue>(values, key, value);
      continue;
    }
    throw new PluginSettingsError(
      "plugin_settings_storage_failed",
      `Plugin private storage accepts scalars only: ${key}`,
    );
  }
  return {values,token};
}

async function loadSnapshot(
  location: PluginPrivateStorageLocation,
): Promise<PrivateSnapshot> {
  let raw: string;
  try {
    raw = await readFile(location.documentPath, "utf-8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {values:{}};
    throw new PluginSettingsError(
      "plugin_settings_storage_failed",
      `Unable to read plugin private storage: ${location.documentPath}`,
    );
  }
  return parseStorageDocument(raw, location);
}

export async function readPluginPrivateStorageDocument(location:PluginPrivateStorageLocation){
  return (await loadSnapshot(location)).values;
}

function revisionOf(location:PluginPrivateStorageLocation,token:string){
  return createHash("sha256").update(JSON.stringify([location.documentPath,token])).digest("hex");
}

export async function readVersionedPrivateStorage(location:PluginPrivateStorageLocation,authorize:()=>unknown){
  return withFileLock(location.documentPath,async()=>{
    const snapshot=await loadSnapshot(location);
    await authorize();
    if(!snapshot.token){
      snapshot.token=randomUUID();
      await writeSnapshot(location,snapshot);
    }
    return {values:snapshot.values,revision:revisionOf(location,snapshot.token)};
  });
}

/**
 * 读-改-写整段持有同一把文件锁。
 *
 * 两个并发写入各自读到旧文档再分别落盘会丢掉其中一个键（最后写入者胜），所以合并必须
 * 和写盘在同一临界区里；锁同时覆盖同进程 FIFO 与跨进程目录锁。
 */
export async function updatePluginPrivateStorageDocument(
  location: PluginPrivateStorageLocation,
  input: { set: PluginSettingsValueMap; clear?: readonly string[]; version?:2; expectedRevision?:string },
  authorizeCommit: () => unknown,
  onCommit?: () => void | Promise<void>,
) {
  return withFileLock(location.documentPath, async () => {
    const document = await loadSnapshot(location);
    const next: PluginOptionValues = { ...document.values, ...input.set };
    for (const key of input.clear ?? []) delete next[key];
    await authorizeCommit();
    if(input.expectedRevision!==undefined&&(!document.token||input.expectedRevision!==revisionOf(location,document.token)))
      return {status:"conflict" as const};
    const changed=!isDeepStrictEqual(document.values,next);
    const token=document.token||input.version===2 ? (!document.token||changed?randomUUID():document.token):undefined;
    await writeSnapshot(location,{values:next,token});
    if (onCommit) {
      // 先在锁内同步通知，以确保计数顺序与替换顺序一致；提交已成功，不等待投递或传播其错误。
      try {
        void Promise.resolve(onCommit()).catch(() => undefined);
      } catch {
        // 同步通知失败也不能改变写入回执。
      }
    }
    return {status:"ok" as const,...(token?{revision:revisionOf(location,token)}:{})};
  });
}

export async function writePluginPrivateStorageDocument(
  location: PluginPrivateStorageLocation,
  values: PluginOptionValues,
): Promise<void> {
  await withFileLock(location.documentPath,async()=>{
    const {token}=await loadSnapshot(location);
    await writeSnapshot(location,{values,token:token?randomUUID():undefined});
  });
}

async function writeSnapshot(location:PluginPrivateStorageLocation,{values,token}:PrivateSnapshot){
  assertPluginPrivateStorageValues(values);
  try {
    await atomicWritePrivateTextFile(location.documentPath, `${JSON.stringify(token?{format:2,values,token}:values, null, 2)}\n`);
  } catch (error) {
    if (error instanceof PluginSettingsError) throw error;
    throw new PluginSettingsError(
      "plugin_settings_storage_failed",
      `Unable to write plugin private storage: ${location.documentPath}`,
    );
  }
}
