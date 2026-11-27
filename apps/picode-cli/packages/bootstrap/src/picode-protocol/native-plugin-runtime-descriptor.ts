import {
  listInstalledPluginRecords,
  readPluginCapabilityGrants,
  resolveCapabilitySourceKind,
  resolvePluginUiCapabilityStates,
  type PluginInstallView,
  type PluginUserConfigDeclarations,
} from "@picode/adapters/plugins";
import {
  isCapabilitySourceEligible,
  parsePluginContributions,
  parsePluginManifestPiExtensions,
  parsePluginManifestToolLabels,
  projectDeclaredUiCapabilities,
  ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
  type PluginCapabilityGrantRecord,
  type PluginContribution,
  type PluginOptionValue,
  type PluginToolLabelEntry,
  type PluginUserConfigOption,
} from "@picode/contracts";
import type { NativePluginAuthorityDescriptor, NativePluginAuthorityQuery } from "@picode/pi-host";
import { PLUGIN_MANIFEST_PATHS } from "@picode/shared";
import { runtimeError } from "./native-plugin-runtime-contract.js";

/**
 * 从不可变安装副本的受管清单读取贡献声明。
 *
 * 装配不能用发现结果当贡献快照：发现读的是可变安装树（还可能来自 `plugins.dirs`），
 * 与 `getPluginInstallView` 捕获的那份副本不是同一代内容。页面作用域与能力声明必须与
 * 安装摘要、授权摘要同源，否则会被换成另一份清单里更宽的面板入口或别的能力。
 * 清单缺失、不是 JSON 对象或声明的插件名变了都不装配。
 */
export async function readNativePluginManifestContributions(input: {
  /** 安装记录里的插件名：副本清单必须仍是同一插件。 */
  name: string;
  pluginId: string;
  view: Pick<PluginInstallView, "readAsset">;
}): Promise<PluginContribution[]> {
  const manifest = await readManagedManifest(input);
  return parsePluginContributions({ raw: manifest.contributions }).contributions;
}

export async function readNativePluginManifestPiExtensions(input: {
  name: string;
  pluginId: string;
  view: Pick<PluginInstallView, "readAsset">;
}): Promise<string[]> {
  const manifest = await readManagedManifest(input);
  return parsePluginManifestPiExtensions(manifest.piExtensions).piExtensions;
}

export async function readNativePluginManifestToolLabels(input: {
  name: string;
  pluginId: string;
  view: Pick<PluginInstallView, "readAsset">;
}): Promise<Record<string, PluginToolLabelEntry>> {
  const manifest = await readManagedManifest(input);
  return parsePluginManifestToolLabels(manifest.toolLabels).toolLabels;
}

export async function readNativePluginManifestUserConfig(input: {
  name: string;
  pluginId: string;
  view: Pick<PluginInstallView, "readAsset">;
}): Promise<PluginUserConfigDeclarations | undefined> {
  const manifest = await readManagedManifest(input);
  return parseManagedUserConfig(manifest.userConfig);
}

const USER_CONFIG_TYPES = new Set<NonNullable<PluginUserConfigOption["type"]>>([
  "string",
  "number",
  "boolean",
  "directory",
  "file",
]);

function isOptionDefault(value: unknown): value is PluginOptionValue {
  return (
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

function parseManagedUserConfig(raw: unknown): PluginUserConfigDeclarations | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const out: Record<string, PluginUserConfigOption> = {};
  let hasEntries = false;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value !== "object" || value === null || Array.isArray(value)) continue;
    const rec = value as Record<string, unknown>;
    const option: PluginUserConfigOption = {
      ...(isOptionDefault(rec.default) ? { default: rec.default } : {}),
      ...(typeof rec.description === "string" ? { description: rec.description } : {}),
      ...(typeof rec.title === "string" ? { title: rec.title } : {}),
      ...(typeof rec.required === "boolean" ? { required: rec.required } : {}),
      ...(typeof rec.sensitive === "boolean" ? { sensitive: rec.sensitive } : {}),
      ...(typeof rec.type === "string" &&
      USER_CONFIG_TYPES.has(rec.type as NonNullable<PluginUserConfigOption["type"]>)
        ? { type: rec.type as NonNullable<PluginUserConfigOption["type"]> }
        : {}),
    };
    Object.defineProperty(out, key, {
      configurable: true,
      enumerable: true,
      value: option,
      writable: true,
    });
    hasEntries = true;
  }
  return hasEntries ? out : undefined;
}

/** 按既有清单优先级读副本：首选清单存在时不再回退旧清单。 */
async function readManagedManifest(input: {
  name: string;
  pluginId: string;
  view: Pick<PluginInstallView, "readAsset">;
}): Promise<Record<string, unknown>> {
  for (const relativePath of PLUGIN_MANIFEST_PATHS) {
    let bytes: Uint8Array;
    try {
      bytes = await input.view.readAsset(relativePath);
    } catch (error) {
      // 不在副本快照里：按优先级试下一份清单，其它错误（代次变化等）原样上报。
      if ((error as { code?: unknown } | undefined)?.code === "plugin_install_unknown_asset") {
        continue;
      }
      throw error;
    }
    return parseManagedManifest(input, relativePath, bytes);
  }
  throw runtimeError(
    "plugin_runtime_unavailable",
    `Plugin manifest is missing from the install copy: ${input.pluginId}`,
  );
}

function parseManagedManifest(
  input: { name: string; pluginId: string },
  relativePath: string,
  bytes: Uint8Array,
): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw runtimeError(
      "plugin_runtime_unavailable",
      `Plugin manifest in the install copy is not JSON: ${relativePath}`,
    );
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw runtimeError(
      "plugin_runtime_unavailable",
      `Plugin manifest in the install copy is not an object: ${relativePath}`,
    );
  }
  const manifest = parsed as Record<string, unknown>;
  const name = typeof manifest.name === "string" ? manifest.name.trim() : "";
  if (name !== input.name) {
    throw runtimeError(
      "plugin_runtime_unavailable",
      `Plugin manifest in the install copy does not describe ${input.pluginId}`,
    );
  }
  return manifest;
}

/**
 * 一次权威读取：安装记录 + 授权库存 + 已捕获的安装代次 → 绑定复核用的描述符。
 *
 * 每次都同步重读 `installed_plugins.json` 与 `plugin_capability_grants.json`：绑定只保存
 * 签发时的快照，撤销与重装因此不需要重载会话就生效。读到记录缺失时返回 `undefined`
 * （调用方按「不可用」拒绝），而不是猜一个授权状态。
 */
export function readNativePluginDescriptor(input: {
  storageRoot: string;
  pluginId: string;
  contributions: readonly PluginContribution[];
  generation: {
    assemblyId: string;
    installDigest: string;
    installIdentity: string;
    viewId: string;
  };
  query: NativePluginAuthorityQuery;
}): NativePluginAuthorityDescriptor | undefined {
  const record = listInstalledPluginRecords(input.storageRoot).find(
    (item) => item.id === input.pluginId,
  );
  if (!record) return undefined;
  const grant = readPluginCapabilityGrants(input.storageRoot).plugins[input.pluginId];
  const base = {
    assemblyId: input.generation.assemblyId,
    installDigest: input.generation.installDigest,
    installIdentity: input.generation.installIdentity,
    pluginId: input.pluginId,
    viewId: input.generation.viewId,
  };
  const target = input.query.target;
  const eligible = isCapabilitySourceEligible(
    resolveCapabilitySourceKind(record, ZCODE_OFFICIAL_PLUGIN_MARKETPLACE),
  );
  if (target.family === "self") {
    return {
      ...base,
      epoch: 0,
      granted: true,
    };
  }
  if (target.family === "legacy") {
    return {
      ...base,
      epoch: grant?.epoch ?? 0,
      granted: eligible && legacyTargetGranted(grant, target.kind, input.generation.installDigest),
    };
  }
  // 目标工作区由绑定作用域推导（`app` 是 Host 级空 key），逐项匹配既有授权库存。
  const state = resolvePluginUiCapabilityStates({
    declarations: projectDeclaredUiCapabilities(input.contributions).declarations,
    ...(grant?.ui ? { grant: grant.ui } : {}),
    eligible,
    installDigest: input.generation.installDigest,
    installIdentity: input.generation.installIdentity,
    workspaceKey: input.query.workspaceKey,
  }).find((item) => item.declaration.id === target.id)?.state;
  const denial =
    state === "pending"
      ? "not_granted"
      : state === "review_required"
        ? "stale_install"
        : (state ?? "unsupported");
  return {
    ...base,
    epoch: grant?.ui?.epoch ?? 0,
    granted: state === "granted",
    ...(denial === "granted" ? {} : { denial }),
  };
}

/** kind 级授权沿用会话装配口径：能力集合含该 kind，且授权摘要仍是这一代安装的摘要。 */
function legacyTargetGranted(
  grant: PluginCapabilityGrantRecord | undefined,
  kind: PluginCapabilityGrantRecord["capabilities"][number],
  installDigest: string,
): boolean {
  return (
    grant !== undefined &&
    grant.capabilities.includes(kind) &&
    grant.installDigest === installDigest
  );
}
