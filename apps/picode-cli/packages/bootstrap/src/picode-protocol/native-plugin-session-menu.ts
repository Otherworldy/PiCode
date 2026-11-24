import { createConfig, resolvePath } from "@picode/adapters/config";
import {
  listInstalledPluginRecords,
  readPluginCapabilityGrants,
  readVerifiedPluginInstallCopyFile,
  resolveCapabilitySourceKind,
  resolvePluginInstallIdentity,
  scanPluginInstallTree,
} from "@picode/adapters/plugins";
import {
  getPluginUiCapability,
  getPluginUiSlot,
  isCapabilitySourceEligible,
  isPluginUiContribution,
  parsePluginContributions,
  PLUGIN_UI_CONTRACT_VERSION,
  PLUGIN_UI_SESSION_MENU_OPEN_DETAILS,
  ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
} from "@picode/contracts";
import {
  NATIVE_PLUGIN_SESSION_MENU_LIMIT,
  PLUGIN_MANIFEST_PATHS,
  zcodeNativePluginSessionMenuCheckSchema,
  type ZCodeNativePluginSessionMenuProof,
} from "@picode/shared";
import { getCliStorageRoot, getPluginStorageRoot } from "../app/paths.js";
import { attachmentIdFor, isUnsupportedNativePluginScope } from "./native-plugin-attachment.js";
import type { NativePluginRuntimeAuthority } from "./native-plugin-runtime-authority.js";

const manifestLimit = 1024 * 1024;
const scanLimits = { maxEntries: 20_000, maxEntryBytes: 50 * 1024 * 1024, maxTotalBytes: 500 * 1024 * 1024 };
const sessionMenuCatalog = { getPluginUiSlot, getPluginUiCapability };

/** Only accepts a Host-derived attachment. No session selector or plugin-specified destination enters CLI. */
export async function readNativePluginSessionMenu(
  runtime: NativePluginRuntimeAuthority,
  raw: unknown,
  options: {
    env?: NodeJS.ProcessEnv | undefined;
    signal?: AbortSignal | undefined;
    catalog?: typeof sessionMenuCatalog;
  } = {},
): Promise<ZCodeNativePluginSessionMenuProof[]> {
  const catalog = options.catalog ?? sessionMenuCatalog;
  // 未发布时，列举与激活复核都在检查附件和读取安装数据之前返回空结果。
  if (
    catalog.getPluginUiSlot("session.menu")?.supported !== true ||
    catalog.getPluginUiCapability(PLUGIN_UI_SESSION_MENU_OPEN_DETAILS)?.supported !== true
  ) {
    return [];
  }

  const parsed = zcodeNativePluginSessionMenuCheckSchema.safeParse(raw);
  if (!parsed.success || isUnsupportedNativePluginScope(parsed.data.workspace)) return [];
  const { workspace, connectionAttachmentId, connectionGeneration, selector } = parsed.data;
  const key = workspace.workspaceIdentity?.trim() || workspace.workspacePath;
  const attachmentId = attachmentIdFor(connectionAttachmentId, workspace);
  const attachment = runtime.authority.readAttachment(attachmentId);
  const attached = () => attachment?.workspaceKey === key &&
    runtime.authority.readAttachment(attachmentId) === attachment &&
    runtime.clientAttachments.readConnectionGeneration(attachmentId) === connectionGeneration;
  if (!attached()) return [];
  const readConfig = () => createConfig({ env: options.env, readOnly: true, workingDirectory: workspace.workspacePath }).config;
  const config = readConfig();
  const storageRoot = runtime.storageRoot;
  if (getPluginStorageRoot(getCliStorageRoot(resolvePath(config.storage.dir))) !== storageRoot) return [];
  const grantFor = (pluginId: string) => readPluginCapabilityGrants(storageRoot).plugins[pluginId]?.ui;
  const records = listInstalledPluginRecords(storageRoot);
  const entries: ZCodeNativePluginSessionMenuProof[] = [];
  for (const record of records.toSorted((left, right) => left.id.localeCompare(right.id))) {
    if (entries.length >= NATIVE_PLUGIN_SESSION_MENU_LIMIT) break;
    if (!attached() || options.signal?.aborted) return [];
    const pluginId = record.id;
    if (selector && pluginId !== selector.pluginId) continue;
    if (!config.plugins.enabledPlugins[pluginId] || !record.installPath || pluginId.length > 256 ||
      !isCapabilitySourceEligible(resolveCapabilitySourceKind(record, ZCODE_OFFICIAL_PLUGIN_MARKETPLACE))) continue;
    const installIdentity = resolvePluginInstallIdentity(record);
    const grant = grantFor(pluginId);
    const scope = grant?.capabilities.find((item) => item.id === PLUGIN_UI_SESSION_MENU_OPEN_DETAILS &&
      item.version === PLUGIN_UI_CONTRACT_VERSION && item.scope === "workspace" && item.workspaceKey === key);
    if (!grant || grant.installIdentity !== installIdentity || !scope?.contributionIds?.length) continue;
    try {
      const scan = await scanPluginInstallTree({ rootPath: record.installPath, limits: scanLimits, ...(options.signal ? { signal: options.signal } : {}) });
      if (scan.digest !== grant.installDigest) continue;
      const manifest = PLUGIN_MANIFEST_PATHS.flatMap((path) => scan.entries.filter((entry) => entry.relativePath === path))[0];
      if (!manifest || manifest.size > manifestLimit) continue;
      const { content } = await readVerifiedPluginInstallCopyFile({
        contentRoot: scan.realRootPath,
        relativePath: manifest.relativePath,
        entry: manifest,
        bounded: true,
        ...(options.signal ? { signal: options.signal } : {}),
      });
      const raw: unknown = JSON.parse(content.toString("utf8"));
      if (!raw || typeof raw !== "object" || !("name" in raw) ||
        typeof raw.name !== "string" || raw.name.trim() !== record.name || !("contributions" in raw)) continue;
      const { contributions } = parsePluginContributions({ raw: raw.contributions });
      // 扫描期间可能重装、停用或撤销。交付前核对原安装记录和 shaped 授权代次。
      const currentRecord = listInstalledPluginRecords(storageRoot).find((item) => item.id === pluginId);
      const currentGrant = grantFor(pluginId);
      if (!attached() || options.signal?.aborted) return [];
      if (!currentRecord || resolvePluginInstallIdentity(currentRecord) !== installIdentity ||
        currentGrant?.epoch !== grant.epoch || currentGrant.installIdentity !== installIdentity ||
        currentGrant.installDigest !== grant.installDigest || !readConfig().plugins.enabledPlugins[pluginId]) continue;
      for (const contribution of contributions) {
        if (entries.length >= NATIVE_PLUGIN_SESSION_MENU_LIMIT) break;
        if (!isPluginUiContribution(contribution) || contribution.slot !== "session.menu" ||
          !contribution.menuAction || !scope.contributionIds.includes(contribution.id) ||
          (selector && contribution.id !== selector.contributionId)) continue;
        entries.push({ pluginId, contributionId: contribution.id, title: contribution.menuAction.title,
          installIdentity, grantEpoch: grant.epoch, hostId: runtime.hostId });
      }
    } catch {
      // 安装目录不可读或扫描中变化时，本次不投影该插件。
    }
  }
  return attached() && !options.signal?.aborted ? entries : [];
}
