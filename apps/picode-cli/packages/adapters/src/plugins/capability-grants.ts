import {
  emptyPluginCapabilityGrants,
  getPluginUiCapability,
  isCapabilitySourceEligible,
  normalizeCapabilityPathPrefixes,
  PLUGIN_CAPABILITY_GRANTS_VERSION,
  PLUGIN_UI_CAPABILITY_GRANT_VERSION,
  PLUGIN_UI_GRANT_HOST_WIDE_KEY,
  requiresPathPrefixConstraint,
  samePathPrefixes,
  supportsPathPrefixConstraint,
  type PluginCapabilityGrantRecord,
  type PluginCapabilityGrantsFile,
  type PluginCapabilitySourceKind,
  type PluginContributionKind,
  type PluginLegacyCapabilityKind,
  type PluginUiCapabilityDeclaration,
  type PluginUiCapabilityGrantItem,
  type PluginUiCapabilityGrantRecord,
  type PluginUiCapabilityGrantRequest,
  type PluginUiCapabilityGrantRevocation,
  type PluginUiCapabilityTrustState,
} from "@picode/contracts";
import { createHash } from "node:crypto";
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
    const ui = readUiGrant(value.ui);
    plugins[pluginId] = {
      pluginId,
      name: typeof value.name === "string" ? value.name : (pluginId.split("@")[0] ?? pluginId),
      marketplace: typeof value.marketplace === "string" ? value.marketplace : "",
      scope: value.scope === "workspace" ? "workspace" : "user",
      capabilities: Array.isArray(value.capabilities)
        ? value.capabilities.filter(
            (kind): kind is PluginContributionKind => typeof kind === "string",
          )
        : [],
      installDigest: value.installDigest,
      ...(typeof value.artifactDigest === "string" ? { artifactDigest: value.artifactDigest } : {}),
      sourceKind: readSourceKind(value.sourceKind),
      epoch: value.epoch,
      grantedAt: typeof value.grantedAt === "string" ? value.grantedAt : "",
      ...(ui ? { ui } : {}),
    };
  }
  return { version: PLUGIN_CAPABILITY_GRANTS_VERSION, plugins };
}

/**
 * 读成形状 UI 授权。任何字段不完整都按「没有这一层」处理：
 * 宁可用得重新批准，也不能把写坏的文件读成已授权。
 */
function readUiGrant(value: unknown): PluginUiCapabilityGrantRecord | undefined {
  if (!isRecord(value)) return undefined;
  if (
    value.version !== PLUGIN_UI_CAPABILITY_GRANT_VERSION ||
    typeof value.installIdentity !== "string" ||
    typeof value.installDigest !== "string"
  ) {
    return undefined;
  }
  // 旧文件把目标工作区存在记录级 `workspaceKey`：读取时并入逐条条目，不写盘。
  const legacyWorkspaceKey =
    typeof value.workspaceKey === "string" ? value.workspaceKey : PLUGIN_UI_GRANT_HOST_WIDE_KEY;
  const capabilities: PluginUiCapabilityGrantItem[] = [];
  for (const item of Array.isArray(value.capabilities) ? value.capabilities : []) {
    if (!isRecord(item)) continue;
    if (
      typeof item.id !== "string" ||
      typeof item.version !== "number" ||
      typeof item.scope !== "string" ||
      typeof item.workspaceKey !== "string"
    ) {
      continue;
    }
    let pathPrefixes: string[] | undefined;
    if (Object.hasOwn(item, "pathPrefixes") && item.pathPrefixes !== undefined) {
      if (!supportsPathPrefixConstraint(item.id)) continue;
      const normalized = normalizeCapabilityPathPrefixes(item.pathPrefixes);
      if (!normalized.ok) continue;
      pathPrefixes = normalized.prefixes;
    } else if (requiresPathPrefixConstraint(item.id)) {
      // 必须声明路径前缀的能力缺了约束，按未授权处理，不能放行任意工作区路径写权限。
      continue;
    }
    capabilities.push({
      grantedAt: typeof item.grantedAt === "string" ? item.grantedAt : "",
      id: item.id,
      ...(pathPrefixes ? { pathPrefixes } : {}),
      scope: item.scope as PluginUiCapabilityGrantItem["scope"],
      version: item.version,
      workspaceKey: item.workspaceKey,
    });
  }
  return {
    capabilities,
    epoch: typeof value.epoch === "number" ? value.epoch : 0,
    installDigest: value.installDigest,
    installIdentity: value.installIdentity,
    ...(typeof value.artifactDigest === "string" ? { artifactDigest: value.artifactDigest } : {}),
    grantedAt: typeof value.grantedAt === "string" ? value.grantedAt : "",
    revoked: readUiRevocations(value.revoked, legacyWorkspaceKey),
    sourceKind: readSourceKind(value.sourceKind),
    version: PLUGIN_UI_CAPABILITY_GRANT_VERSION,
  };
}

/** 撤销标记读取：旧格式是能力 ID 字符串数组，新格式逐 (ID, 工作区) 记录。 */
function readUiRevocations(
  value: unknown,
  legacyWorkspaceKey: string,
): PluginUiCapabilityGrantRevocation[] {
  const revoked: PluginUiCapabilityGrantRevocation[] = [];
  for (const entry of Array.isArray(value) ? value : []) {
    if (typeof entry === "string") {
      revoked.push({ id: entry, workspaceKey: legacyWorkspaceKey });
      continue;
    }
    if (!isRecord(entry) || typeof entry.id !== "string") continue;
    if (typeof entry.workspaceKey !== "string") continue;
    revoked.push({ id: entry.id, workspaceKey: entry.workspaceKey });
  }
  return revoked;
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
 * 安装实例身份：同一安装记录稳定，真正重写记录（即使内容相同、同一毫秒）后变化。
 * 摘要只能证明内容一致，证明不了「还是用户审阅过的那次安装」，因此成形状授权
 * 额外绑定这个身份，重装后旧批准自动变为待复核。
 * 没有代次的旧记录按记录字段推导同一个稳定值，读取不写盘：升级前的授权继续有效，
 * 直到该记录真的被重写。
 */
export function resolvePluginInstallIdentity(record: InstalledPluginRecord): string {
  const generation = record.installGeneration;
  if (generation) {
    return createHash("sha256")
      .update(["install-generation", record.id, generation].join("\u0000"))
      .digest("hex");
  }
  return createHash("sha256")
    .update(
      [
        record.id,
        record.marketplace,
        record.version,
        record.installPath,
        record.installedAt,
        record.updatedAt ?? "",
      ].join("\u0000"),
    )
    .digest("hex");
}

/** 成形状 UI 授权申请：能力身份由宿主校验后再落盘。 */
export interface PluginUiGrantInput {
  capabilities: readonly (PluginUiCapabilityGrantRequest & { contributionIds?: readonly string[] })[];
  /** `workspaceIdentity?.trim() || workspacePath`，由宿主从请求目标推导。 */
  workspaceKey: string;
  /**
   * 用户确认时看到的安装树摘要与安装实例身份，两者都必须提供：
   * 摘要只能证明内容一致，身份才能证明还是审阅过的那一代安装。
   */
  expectedInstallDigest: string;
  expectedInstallIdentity: string;
}

/**
 * 授予：宿主重新解析安装记录、安装树摘要与安装实例，Renderer 只提供插件 id 和申请。
 * 摘要变化（升级/降级/重装/目录被改）或安装实例被替换时拒绝，要求重新确认。
 */
export async function grantPluginCapabilities(input: {
  storageRoot: string;
  grants?: PluginCapabilityGrantsFile;
  target: PluginCapabilityGrantTarget;
  // kind 级授权入口只接受旧投影认可的能力；`ui` 等未接入授权的 kind 在类型上就进不来。
  capabilities?: readonly PluginLegacyCapabilityKind[];
  /** 成形状 UI 授权；与 kind 级授权分开落盘，各自只增自己的 epoch。 */
  ui?: PluginUiGrantInput;
  /** Renderer 看到的安装摘要；缺失时不做并发一致性校验（仅 kind 级旧语义）。 */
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
  if ((input.capabilities?.length ?? 0) === 0 && (input.ui?.capabilities.length ?? 0) === 0) {
    throw grantError("plugin_capability_invalid", "At least one capability is required");
  }
  if (input.ui && !input.ui.workspaceKey) {
    throw grantError(
      "plugin_capability_invalid",
      "Shaped capability grants must name their target workspace",
    );
  }
  if (input.ui && (!input.ui.expectedInstallDigest || !input.ui.expectedInstallIdentity)) {
    // 成形状授权必须同时带上审阅时的摘要与安装实例身份：缺一个就无法证明还是同一代安装。
    throw grantError(
      "plugin_capability_invalid",
      "Shaped capability grants require the reviewed install digest and identity",
    );
  }
  const installDigest = computePluginInstallDigest(input.target.rootPath);
  const expectedDigests = [input.expectedInstallDigest, input.ui?.expectedInstallDigest].filter(
    (digest): digest is string => typeof digest === "string",
  );
  if (expectedDigests.some((expected) => expected !== installDigest)) {
    throw grantError(
      "plugin_capability_stale_install",
      "Installed plugin content changed since it was reviewed",
    );
  }
  // 身份必须与当前安装记录精确一致：内容相同但被重装成新代次也不能接受旧确认。
  const installIdentity = resolvePluginInstallIdentity(record);
  if (input.ui && input.ui.expectedInstallIdentity !== installIdentity) {
    throw grantError(
      "plugin_capability_stale_install",
      "Installed plugin instance changed since it was reviewed",
    );
  }
  const grants = input.grants ?? readPluginCapabilityGrants(input.storageRoot);
  const previous = grants.plugins[record.id];
  // 安装内容变化时不许沿用旧授权：epoch 继续递增，能力从空开始。
  const carryOver =
    previous && previous.installDigest === installDigest ? previous.capabilities : [];
  const grantedAt = (input.now?.() ?? new Date()).toISOString();
  const legacyCapabilities = input.capabilities
    ? [...new Set([...carryOver, ...input.capabilities])]
    : carryOver;
  // 成形状授权与 kind 级授权使用独立代次：只改一侧不得让另一侧的会话绑定失效。
  const legacyEpoch =
    input.capabilities !== undefined ? (previous?.epoch ?? 0) + 1 : (previous?.epoch ?? 0);
  const uiEpoch =
    input.ui !== undefined ? (previous?.ui?.epoch ?? 0) + 1 : (previous?.ui?.epoch ?? 0);
  const next: PluginCapabilityGrantRecord = {
    pluginId: record.id,
    name: record.name,
    marketplace: record.marketplace,
    scope: record.scope,
    capabilities: legacyCapabilities,
    installDigest,
    ...(readPluginSourceSha(record.source)
      ? { artifactDigest: readPluginSourceSha(record.source) }
      : {}),
    sourceKind,
    epoch: legacyEpoch,
    grantedAt,
    ...(input.ui
      ? {
          ui: mergeUiGrant({
            epoch: uiEpoch,
            grantedAt,
            installDigest,
            installIdentity,
            previous: previous?.ui,
            requested: input.ui,
            record,
            sourceKind,
          }),
        }
      : previous?.ui &&
          previous.ui.installDigest === installDigest &&
          previous.ui.installIdentity === installIdentity
        ? // 只有同一安装实例、同一内容上的成形状授权才能随 kind 级写入保留；
          // 旧一代留下的记录既不继承也不继续挂在新内容上。
          { ui: previous.ui }
        : {}),
  };
  const file: PluginCapabilityGrantsFile = {
    version: PLUGIN_CAPABILITY_GRANTS_VERSION,
    plugins: { ...grants.plugins, [record.id]: next },
  };
  await writePluginCapabilityGrants(input.storageRoot, file);
  return { record: next, grants: file };
}

/**
 * 把本次申请合并进成形状授权。
 * 插件设置页的授权语义是 Host 级全局授权：批准后对整个 Host 所有本地工作区生效
 *（记为 `PLUGIN_UI_GRANT_HOST_WIDE_KEY`），同时清理该能力 ID 在历史工作区上的旧条目与撤销标记。
 * 换安装实例或换内容摘要才从空开始。
 */
function mergeUiGrant(input: {
  epoch: number;
  grantedAt: string;
  installDigest: string;
  installIdentity: string;
  previous: PluginUiCapabilityGrantRecord | undefined;
  requested: PluginUiGrantInput;
  record: InstalledPluginRecord;
  sourceKind: PluginCapabilitySourceKind;
}): PluginUiCapabilityGrantRecord {
  const previous = input.previous;
  const carried = Boolean(
    previous &&
    previous.installIdentity === input.installIdentity &&
    previous.installDigest === input.installDigest,
  );
  const carryOver = carried && previous ? previous.capabilities : [];
  const requested = input.requested.capabilities.map((capability) => {
    let pathPrefixes: string[] | undefined;
    if (capability.pathPrefixes !== undefined) {
      if (!supportsPathPrefixConstraint(capability.id)) {
        throw grantError(
          "plugin_capability_invalid",
          `Capability ${capability.id} does not support pathPrefixes`,
        );
      }
      const normalized = normalizeCapabilityPathPrefixes(capability.pathPrefixes);
      if (!normalized.ok) {
        throw grantError(
          "plugin_capability_invalid",
          `Invalid pathPrefixes for ${capability.id}: ${normalized.reason}`,
        );
      }
      pathPrefixes = normalized.prefixes;
    } else if (requiresPathPrefixConstraint(capability.id)) {
      throw grantError(
        "plugin_capability_invalid",
        `Capability ${capability.id} requires non-empty pathPrefixes`,
      );
    }
    return {
      capability: pathPrefixes ? { ...capability, pathPrefixes } : capability,
      workspaceKey: PLUGIN_UI_GRANT_HOST_WIDE_KEY,
    };
  });
  // 按能力 ID 全局替换：清掉同 ID 在旧版本中遗留的工作区级条目，收敛成一条全局条目。
  const replacedIds = new Set(requested.map(({ capability }) => capability.id));
  const merged = new Map(
    carryOver
      .filter((item) => !replacedIds.has(item.id))
      .map((item) => [grantItemKey(item.id, item.workspaceKey), item] as const),
  );
  for (const { capability, workspaceKey } of requested) {
    merged.set(grantItemKey(capability.id, workspaceKey), {
      grantedAt: input.grantedAt,
      id: capability.id,
      ...(capability.pathPrefixes ? { pathPrefixes: capability.pathPrefixes } : {}),
      scope: capability.scope,
      version: capability.version,
      workspaceKey,
    });
  }
  return {
    capabilities: [...merged.values()],
    epoch: input.epoch,
    grantedAt: input.grantedAt,
    installDigest: input.installDigest,
    installIdentity: input.installIdentity,
    ...(readPluginSourceSha(input.record.source)
      ? { artifactDigest: readPluginSourceSha(input.record.source) }
      : {}),
    // 重新授权清掉该能力 ID 的全部撤销标记（含历史逐工作区残留）：否则已批准的能力会被读成「已撤销」。
    revoked: (carried && previous ? previous.revoked : []).filter(
      (entry) => !replacedIds.has(entry.id),
    ),
    sourceKind: input.sourceKind,
    version: PLUGIN_UI_CAPABILITY_GRANT_VERSION,
  };
}

/** 条目唯一键（兼容历史文件中可能并存的旧工作区条目）。 */
function grantItemKey(id: string, workspaceKey: string): string {
  return `${workspaceKey}\u0000${id}`;
}

/**
 * 撤销：kind 集合与成形状授权各自结算、各自递增自己的 epoch。
 * 缺省（v1 无字段）只撤全部 kind，保持旧语义，不动 shaped 记录。
 * 持久化完成才算生效。
 */
export async function revokePluginCapabilities(input: {
  storageRoot: string;
  pluginId: string;
  // 撤销允许传入旧记录里已有的任意 kind（含未来放开的能力），删除不存在的项是空操作。
  capabilities?: readonly PluginContributionKind[];
  /**
   * 成形状 UI 授权按能力 ID 撤销；只有该字段出现才是 shaped 撤销（空数组表示清空该目标全部）。
   * 缺省时不碰 shaped 记录（v1 缺省撤销只影响 kind）。
   */
  uiCapabilityIds?: readonly string[];
  /**
   * 成形状授权的目标工作区（`workspaceIdentity?.trim() || workspacePath`）。
   * 给了就只结算该目标（以及 Host 级的 `app` 项），其他工作区的同 ID 授权不动；
   * 缺省时按直接调用者的旧语义清掉该 ID 在所有工作区的条目。
   */
  workspaceKey?: string;
  now?: () => Date;
}): Promise<{
  record: PluginCapabilityGrantRecord | undefined;
  grants: PluginCapabilityGrantsFile;
}> {
  const grants = readPluginCapabilityGrants(input.storageRoot);
  const previous = grants.plugins[input.pluginId];
  if (!previous) {
    return { record: undefined, grants };
  }
  const shapedRevoke = input.uiCapabilityIds !== undefined;
  // v1（无 capabilities 也无 uiCapabilityIds）仍是「撤销全部 kind」的旧语义；
  // 只有显式 uiCapabilityIds 才结算 shaped。
  const revokeLegacy = input.capabilities !== undefined || !shapedRevoke;
  const remaining = revokeLegacy
    ? input.capabilities
      ? previous.capabilities.filter((kind) => !input.capabilities?.includes(kind))
      : []
    : previous.capabilities;
  const next: PluginCapabilityGrantRecord = {
    ...previous,
    capabilities: remaining,
    ...(previous.ui
      ? {
          ui: shapedRevoke
            ? revokeUiGrant({
                // 空数组是显式清空：撤掉目标（含 Host 级 `app`）下的全部 shaped 条目。
                ids: input.uiCapabilityIds,
                revokeAll: (input.uiCapabilityIds?.length ?? 0) === 0,
                ui: previous.ui,
                workspaceKey: input.workspaceKey,
                epoch: previous.ui.epoch + 1,
              })
            : previous.ui,
        }
      : {}),
    epoch: revokeLegacy ? previous.epoch + 1 : previous.epoch,
    grantedAt: (input.now?.() ?? new Date()).toISOString(),
  };
  const file: PluginCapabilityGrantsFile = {
    version: PLUGIN_CAPABILITY_GRANTS_VERSION,
    plugins: { ...grants.plugins, [input.pluginId]: next },
  };
  await writePluginCapabilityGrants(input.storageRoot, file);
  return { record: next, grants: file };
}

/**
 * 撤销成形状授权：全局结算该能力 ID（同时清掉历史工作区残留），
 * 并在 `revoked` 中记为 Host 级 `workspaceKey: ""`，避免其他工作区继续持有旧授权。
 */
function revokeUiGrant(input: {
  epoch: number;
  ids: readonly string[] | undefined;
  revokeAll: boolean;
  ui: PluginUiCapabilityGrantRecord;
  workspaceKey: string | undefined;
}): PluginUiCapabilityGrantRecord {
  const removed = input.ui.capabilities.filter(
    (item) => input.revokeAll || input.ids?.includes(item.id) === true,
  );
  const removedIds = new Set(removed.map((item) => item.id));
  return {
    ...input.ui,
    capabilities: input.ui.capabilities.filter((item) => !removedIds.has(item.id)),
    epoch: input.epoch,
    revoked: mergeUiRevocations(
      input.ui.revoked.filter((entry) => !removedIds.has(entry.id)),
      [...removedIds].map((id) => ({ id, workspaceKey: PLUGIN_UI_GRANT_HOST_WIDE_KEY })),
    ),
  };
}

/** 撤销标记按 (ID, 工作区) 去重并排序：重复撤销、换工作区撤销都得到同一份稳定记录。 */
function mergeUiRevocations(
  existing: readonly PluginUiCapabilityGrantRevocation[],
  added: readonly PluginUiCapabilityGrantRevocation[],
): PluginUiCapabilityGrantRevocation[] {
  const byKey = new Map<string, PluginUiCapabilityGrantRevocation>();
  for (const entry of [...existing, ...added]) {
    byKey.set(grantItemKey(entry.id, entry.workspaceKey), entry);
  }
  return [...byKey.entries()]
    .toSorted(([left], [right]) => left.localeCompare(right))
    .map(([, entry]) => entry);
}

/**
 * 成形状授权的当前状态。`available` 由公开目录单独给出，不在这里折叠：
 * 已授权但宿主未实现的能力必须是「已授权 + 不可用」，不能显示成可用。
 */
export function resolvePluginUiCapabilityStates(input: {
  declarations: readonly PluginUiCapabilityDeclaration[];
  grant?: PluginUiCapabilityGrantRecord;
  installDigest?: string;
  installIdentity?: string;
  eligible: boolean;
  workspaceKey: string;
}): Array<{ declaration: PluginUiCapabilityDeclaration; state: PluginUiCapabilityTrustState }> {
  const grant = input.grant;
  return input.declarations.map((declaration) => ({
    declaration,
    state: resolveUiCapabilityState({ ...input, declaration, grant }),
  }));
}

function matchesDeclarationContract(
  item: PluginUiCapabilityGrantItem,
  declaration: PluginUiCapabilityDeclaration,
): boolean {
  return (
    item.version === declaration.version &&
    item.scope === declaration.scope &&
    samePathPrefixes(item.pathPrefixes, declaration.pathPrefixes)
  );
}

function resolveUiCapabilityState(input: {
  declaration: PluginUiCapabilityDeclaration;
  eligible: boolean;
  grant?: PluginUiCapabilityGrantRecord;
  installDigest?: string;
  installIdentity?: string;
  workspaceKey: string;
}): PluginUiCapabilityTrustState {
  const { declaration } = input;
  // 公开目录不认识的 ID 不可授权：不给未发布的契约发权限。
  if (!getPluginUiCapability(declaration.id)) return "unsupported";
  if (!input.eligible) return "untrusted_source";
  const candidates = (input.grant?.capabilities ?? []).filter(
    (entry) => entry.id === declaration.id,
  );
  // 优先读取全局条目（""），其次读取当前工作区或历史其它工作区有效授权（向后兼容旧文件）。
  const globalItem = candidates.find(
    (entry) => entry.workspaceKey === PLUGIN_UI_GRANT_HOST_WIDE_KEY,
  );
  const exactItem = candidates.find((entry) => entry.workspaceKey === input.workspaceKey);
  const revokedForTarget = input.grant?.revoked.some(
    (entry) =>
      entry.id === declaration.id &&
      (entry.workspaceKey === PLUGIN_UI_GRANT_HOST_WIDE_KEY ||
        entry.workspaceKey === input.workspaceKey),
  );
  if (globalItem) {
    if (!matchesDeclarationContract(globalItem, declaration)) return "review_required";
    if (
      !input.installIdentity ||
      !input.installDigest ||
      input.grant?.installIdentity !== input.installIdentity ||
      input.grant?.installDigest !== input.installDigest
    ) {
      return "review_required";
    }
    return "granted";
  }
  if (revokedForTarget) return "revoked";
  const item =
    exactItem ??
    candidates.find((entry) => matchesDeclarationContract(entry, declaration)) ??
    candidates[0];
  if (item) {
    // 目录升版、作用域或路径前缀约束变化后，旧批准仍只适用于旧契约。
    if (!matchesDeclarationContract(item, declaration)) {
      return "review_required";
    }
    if (
      !input.installIdentity ||
      !input.installDigest ||
      input.grant?.installIdentity !== input.installIdentity ||
      input.grant?.installDigest !== input.installDigest
    ) {
      return "review_required";
    }
    return "granted";
  }
  return "pending";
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
