import {
  emptyPluginCapabilityGrants,
  isCapabilitySourceEligible,
  PLUGIN_CAPABILITY_GRANTS_VERSION,
  type PluginCapabilityGrantRecord,
  type PluginCapabilityGrantsFile,
  type PluginCapabilitySourceKind,
  type PluginContributionKind,
} from "@picode/contracts";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { InstalledPluginRecord } from "./marketplace.js";
import { writeFileAtomically } from "./atomic-directory.js";
import { readPluginSourceSha } from "./marketplace.js";
import { computePluginInstallDigest } from "./install-digest.js";
import { isLocalPluginSource, PICODE_LOCAL_PLUGIN_MARKETPLACE } from "./local-source.js";

export const PLUGIN_CAPABILITY_GRANTS_FILE = "plugin_capability_grants.json";

export interface PluginCapabilityGrantError extends Error {
  code:
    | "plugin_capability_untrusted_source"
    | "plugin_capability_stale_install"
    | "plugin_not_found"
    | "plugin_capability_invalid";
}

function grantError(code: PluginCapabilityGrantError["code"], message: string): Error {
  return Object.assign(new Error(message), { code });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as unknown;
  } catch {
    return undefined;
  }
}

/** 读授权文件。缺失或损坏都按空授权处理：授权只能显式建立。 */
export function readPluginCapabilityGrants(storageRoot: string): PluginCapabilityGrantsFile {
  const raw = readJson(join(storageRoot, PLUGIN_CAPABILITY_GRANTS_FILE));
  if (!isRecord(raw) || raw.version !== PLUGIN_CAPABILITY_GRANTS_VERSION) {
    return emptyPluginCapabilityGrants();
  }
  const plugins: Record<string, PluginCapabilityGrantRecord> = {};
  for (const [pluginId, value] of Object.entries(isRecord(raw.plugins) ? raw.plugins : {})) {
    if (!isRecord(value)) continue;
    if (typeof value.installDigest !== "string" || typeof value.epoch !== "number") continue;
    plugins[pluginId] = {
      pluginId,
      name: typeof value.name === "string" ? value.name : pluginId.split("@")[0] ?? pluginId,
      marketplace: typeof value.marketplace === "string" ? value.marketplace : "",
      scope: value.scope === "workspace" ? "workspace" : "user",
      capabilities: Array.isArray(value.capabilities)
        ? value.capabilities.filter((kind): kind is PluginContributionKind => typeof kind === "string")
        : [],
      installDigest: value.installDigest,
      ...(typeof value.artifactDigest === "string" ? { artifactDigest: value.artifactDigest } : {}),
      sourceKind: readSourceKind(value.sourceKind),
      epoch: value.epoch,
      grantedAt: typeof value.grantedAt === "string" ? value.grantedAt : "",
    };
  }
  return { version: PLUGIN_CAPABILITY_GRANTS_VERSION, plugins };
}

function readSourceKind(value: unknown): PluginCapabilitySourceKind {
  return value === "official" ||
    value === "zip" ||
    value === "inline" ||
    value === "local" ||
    value === "cache"
    ? value
    : "cache";
}

export async function writePluginCapabilityGrants(
  storageRoot: string,
  file: PluginCapabilityGrantsFile,
): Promise<void> {
  mkdirSync(storageRoot, { recursive: true });
  // 原子写：撤销回执必须在持久化之后，不能让半截文件变成“已撤销”。
  await writeFileAtomically(
    join(storageRoot, PLUGIN_CAPABILITY_GRANTS_FILE),
    `${JSON.stringify(file, null, 2)}\n`,
  );
  if (!existsSync(join(storageRoot, PLUGIN_CAPABILITY_GRANTS_FILE))) {
    throw grantError("plugin_capability_invalid", "Failed to persist capability grants");
  }
}

/**
 * 来源资格：官方 seed 缓存、宿主校验过 sha256 的 HTTPS zip，以及本机导入的受管快照。
 * ZIP 摘要只证明完整性，不证明发布者身份；本地导入同理，授权仍要用户单独确认，
 * 且继续绑定 Host 计算的安装树摘要。
 */
export function resolveCapabilitySourceKind(
  record: InstalledPluginRecord,
  officialMarketplace: string,
): PluginCapabilitySourceKind {
  if (record.marketplace === officialMarketplace) return "official";
  if (record.marketplace === PICODE_LOCAL_PLUGIN_MARKETPLACE) {
    // 保留 id 不等于本地来源：没有本地来源标记的同 id 记录（伪造市场/配置）仍按不可授权处理。
    return isLocalPluginSource(record.source) ? "local" : "cache";
  }
  const source = record.source;
  if (isRecord(source) && source.source === "url" && source.type === "zip") return "zip";
  if (isRecord(source) && typeof source.sha === "string") return "cache";
  return "cache";
}

export interface PluginCapabilityGrantTarget {
  record: InstalledPluginRecord;
  rootPath: string;
  officialMarketplace: string;
}

export interface PluginCapabilityGrantResult {
  record: PluginCapabilityGrantRecord;
  grants: PluginCapabilityGrantsFile;
}

/**
 * 授予：宿主重新解析安装记录与安装树摘要，Renderer 只提供插件 id 与能力。
 * 摘要变化（升级/降级/重装/目录被改）时拒绝，要求重新确认。
 */
export async function grantPluginCapabilities(input: {
  storageRoot: string;
  grants?: PluginCapabilityGrantsFile;
  target: PluginCapabilityGrantTarget;
  capabilities: readonly PluginContributionKind[];
  /** Renderer 看到的安装摘要；缺失时不做并发一致性校验。 */
  expectedInstallDigest?: string;
  now?: () => Date;
}): Promise<PluginCapabilityGrantResult> {
  const { record } = input.target;
  const sourceKind = resolveCapabilitySourceKind(record, input.target.officialMarketplace);
  if (!isCapabilitySourceEligible(sourceKind)) {
    throw grantError(
      "plugin_capability_untrusted_source",
      `Plugin source is not eligible for host capabilities: ${sourceKind}`,
    );
  }
  if (input.capabilities.length === 0) {
    throw grantError("plugin_capability_invalid", "At least one capability is required");
  }
  const installDigest = computePluginInstallDigest(input.target.rootPath);
  if (input.expectedInstallDigest && input.expectedInstallDigest !== installDigest) {
    throw grantError(
      "plugin_capability_stale_install",
      "Installed plugin content changed since it was reviewed",
    );
  }
  const grants = input.grants ?? readPluginCapabilityGrants(input.storageRoot);
  const previous = grants.plugins[record.id];
  // 安装内容变化时不许沿用旧授权：epoch 继续递增，能力从空开始。
  const carryOver =
    previous && previous.installDigest === installDigest ? previous.capabilities : [];
  const next: PluginCapabilityGrantRecord = {
    pluginId: record.id,
    name: record.name,
    marketplace: record.marketplace,
    scope: record.scope,
    capabilities: [...new Set([...carryOver, ...input.capabilities])],
    installDigest,
    ...(readPluginSourceSha(record.source) ? { artifactDigest: readPluginSourceSha(record.source) } : {}),
    sourceKind,
    epoch: (previous?.epoch ?? 0) + 1,
    grantedAt: (input.now?.() ?? new Date()).toISOString(),
  };
  const file: PluginCapabilityGrantsFile = {
    version: PLUGIN_CAPABILITY_GRANTS_VERSION,
    plugins: { ...grants.plugins, [record.id]: next },
  };
  await writePluginCapabilityGrants(input.storageRoot, file);
  return { record: next, grants: file };
}

/** 撤销：删除指定能力（缺省全部）并 `epoch+1`。持久化完成才算生效。 */
export async function revokePluginCapabilities(input: {
  storageRoot: string;
  pluginId: string;
  capabilities?: readonly PluginContributionKind[];
  now?: () => Date;
}): Promise<{ record: PluginCapabilityGrantRecord | undefined; grants: PluginCapabilityGrantsFile }> {
  const grants = readPluginCapabilityGrants(input.storageRoot);
  const previous = grants.plugins[input.pluginId];
  if (!previous) {
    return { record: undefined, grants };
  }
  const remaining = input.capabilities
    ? previous.capabilities.filter((kind) => !input.capabilities?.includes(kind))
    : [];
  const next: PluginCapabilityGrantRecord = {
    ...previous,
    capabilities: remaining,
    epoch: previous.epoch + 1,
    grantedAt: (input.now?.() ?? new Date()).toISOString(),
  };
  const file: PluginCapabilityGrantsFile = {
    version: PLUGIN_CAPABILITY_GRANTS_VERSION,
    plugins: { ...grants.plugins, [input.pluginId]: next },
  };
  await writePluginCapabilityGrants(input.storageRoot, file);
  return { record: next, grants: file };
}

/** 卸载后清掉记录，避免同 id 新安装继承旧 epoch 与能力。 */
export async function forgetPluginCapabilityGrants(input: {
  storageRoot: string;
  pluginId: string;
}): Promise<void> {
  const grants = readPluginCapabilityGrants(input.storageRoot);
  if (!grants.plugins[input.pluginId]) return;
  const plugins = { ...grants.plugins };
  delete plugins[input.pluginId];
  await writePluginCapabilityGrants(input.storageRoot, {
    version: PLUGIN_CAPABILITY_GRANTS_VERSION,
    plugins,
  });
}
