import { ensureAppDataDir } from "@picode/shared/node";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { lstat, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import { createConfig, resolvePath } from "@picode/adapters/config";
import {
  computePluginInstallDigest,
  computePluginInstallDigestAsync,
  getPluginInstallView,
  listInstalledPluginRecords,
  PICODE_LOCAL_PLUGIN_MARKETPLACE,
  readLocalPluginInstallDigest,
  readPluginCapabilityGrants,
  resolveCapabilitySourceKind,
  resolvePluginInstallIdentity,
  resolvePluginUiCapabilityStates,
} from "@picode/adapters/plugins";
import {
  isCapabilitySourceEligible, PLUGIN_TOOL_INTERACTION_RESPOND, PLUGIN_TOOL_INTERACTION_IMAGES,
  isNativePluginToolContribution,
  isPluginModeContribution,
  isPluginToolPolicyContribution,
  isValidPluginPiExtensionEntry,
  PLUGIN_UI_APP_MODELS_COMPLETE_CAPABILITY,
  projectDeclaredUiCapabilities,
  ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
  type NativePluginToolBinding,
  type PluginMetadata,
} from "@picode/contracts";
import { registeredToolInteractionTargets } from "./registered-tool-interactions.js";
import { resolveZCodePlugins } from "../plugins.js";
import { normalizeAgentProfiles } from "@picode/core";
import { type Logger, type McpServerConfig } from "@picode/contracts";
import type { PluginCapabilityGrantRecord } from "@picode/contracts";
import {
  NativePluginModelCompleteError,
  NativePluginModelCompletionGate,
  toZcodeSubagentProfile,
  withScopedWorkspaceFileLock,
  type NativePluginCapabilityBinding,
  type NativePluginModeEntry,
  type NativePluginPiExtensionEntry,
  type PiCapabilityPorts,
} from "@picode/pi-host";
import { readLayeredPluginConfigSnapshot } from "./native-plugin-layered-config.js";
import { readNativePluginManifestUserConfig } from "./native-plugin-runtime-descriptor.js";
import { resolveHostBrowserCapability } from "../app/built-in-node-repl.js";
import { getCliStorageRoot, getPluginStorageRoot } from "../app/paths.js";
import { resolveStartupPlugins } from "../app/startup-marks.js";
import { StartupTimer, startupNow } from "../startup-logging.js";
import {
  createNodeReplBrowserBroker,
  injectNodeReplBrowserBroker,
  type NodeReplBrowserBroker,
} from "../app/node-repl-browser-broker.js";
import { loadZCodeAgentProfiles } from "../subagents.js";
import type { ZCodeProtocolAgentServerContext } from "./server-types.js";

const HOST_BROWSER_SERVER = "node_repl";
let hostBrowserBroker: NodeReplBrowserBroker | undefined;
let hostBrowserServer: McpServerConfig | undefined;
let hostBrowserSkillPath: string | undefined;
let hostBrowserStorageRoot: string | undefined;

function pluginStorageRoot(context: ZCodeProtocolAgentServerContext, cwd: string): string {
  const configResult = createConfig({
    env: context.deps.env,
    workingDirectory: cwd,
  });
  return getPluginStorageRoot(getCliStorageRoot(resolvePath(configResult.config.storage.dir)));
}

export function readBrowserHostEnabled(env: NodeJS.ProcessEnv | undefined): boolean {
  const home =
    env?.ZCODE_DESKTOP_HOME_DIR?.trim() ||
    env?.HOME?.trim() ||
    env?.USERPROFILE?.trim() ||
    homedir();
  try {
    const raw = JSON.parse(
      readFileSync(join(ensureAppDataDir(home), "v2", "setting.json"), "utf8"),
    ) as {
      browserHostEnabled?: unknown;
    };
    return raw.browserHostEnabled !== false;
  } catch {
    return true;
  }
}

function ensureHostBrowser(
  context: ZCodeProtocolAgentServerContext,
  cwd: string,
): { server: McpServerConfig; skillPath: string } | undefined {
  if (!readBrowserHostEnabled(context.deps.env)) return undefined;
  const port = context.browserControlPort;
  const logger = context.logger;
  if (!port || !logger) return undefined;
  const storageRoot = pluginStorageRoot(context, cwd);
  if (hostBrowserServer && hostBrowserSkillPath && hostBrowserStorageRoot === storageRoot) {
    return { server: hostBrowserServer, skillPath: hostBrowserSkillPath };
  }
  const resolved = resolveHostBrowserCapability({
    logger,
    storageRoot,
    workingDirectory: cwd,
  });
  if (!resolved) {
    logger.warn?.("host browser capability unavailable", { storageRoot });
    return undefined;
  }
  hostBrowserBroker ??= createNodeReplBrowserBroker({
    browserControlPort: port,
    logger,
    platform: context.deps.platform,
  });
  hostBrowserServer = injectNodeReplBrowserBroker(
    { [HOST_BROWSER_SERVER]: resolved.server },
    hostBrowserBroker,
  )[HOST_BROWSER_SERVER];
  hostBrowserSkillPath = resolved.skillPath;
  hostBrowserStorageRoot = storageRoot;
  return hostBrowserServer
    ? { server: hostBrowserServer, skillPath: hostBrowserSkillPath }
    : undefined;
}

export function hostBrowserSkillPaths(
  context: ZCodeProtocolAgentServerContext,
  cwd: string,
): string[] {
  const host = ensureHostBrowser(context, cwd);
  return host ? [host.skillPath] : [];
}

const noopLogger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => noopLogger,
} as unknown as Logger;

/** Plugin MCP and the built-in browser server. User servers are read from Pi mcp.json. */
export async function piRuntimeMcpServers(
  context: ZCodeProtocolAgentServerContext,
  cwd: string,
): Promise<Array<{ name: string; config: Record<string, unknown> }>> {
  const configResult = createConfig({
    env: context.deps.env,
    workingDirectory: cwd,
  });
  const cliStorageRoot = getCliStorageRoot(resolvePath(configResult.config.storage.dir));
  const pluginOutcome = resolveStartupPlugins({
    cliStorageRoot,
    configResult,
    env: context.deps.env,
    logger: context.logger,
    options: {},
    startupTimer: new StartupTimer(
      context.logger ?? noopLogger,
      { module: "bootstrap.pi_mcp", workspacePath: cwd },
      startupNow(),
    ),
    workingDirectory: cwd,
  });
  const host = ensureHostBrowser(context, cwd);
  if (hostBrowserBroker) await hostBrowserBroker.ready.catch(() => undefined);
  const servers: Record<string, McpServerConfig> = {
    ...pluginOutcome.mcpServers,
    ...(host ? { [HOST_BROWSER_SERVER]: host.server } : {}),
  };
  // 连接名不带来源；MCP Apps 资源与工具按注册时绑定的 owner 隔离。
  const owners = pluginOutcome.mcpServerOwners;
  return Object.entries(servers)
    .filter(([, server]) => server.enabled !== false)
    .map(([name, config]) => ({
      name,
      config: { ...config },
      ...(owners[name] ? { owner: owners[name] } : {}),
    }));
}

/**
 * 已授予 `skill` 贡献的技能根（绝对路径）。
 * 撤销后下次 reload 就不再出现：这里每次都按当前授权重算，不缓存。
 */
export function nativePluginSkillPaths(
  context: ZCodeProtocolAgentServerContext,
  cwd: string,
): string[] {
  const configResult = createConfig({ env: context.deps.env, workingDirectory: cwd });
  const storageRoot = getPluginStorageRoot(
    getCliStorageRoot(resolvePath(configResult.config.storage.dir)),
  );
  const outcome = resolveZCodePlugins({
    configResult,
    logger: context.logger,
    workingDirectory: cwd,
  });
  const grants = readPluginCapabilityGrants(storageRoot);
  const paths: string[] = [];
  for (const plugin of outcome.plugins) {
    if (!plugin.enabled) continue;
    const grant = grants.plugins[plugin.id];
    if (!grant?.capabilities.includes("skill")) continue;
    let digest: string | undefined;
    try {
      digest = computePluginInstallDigest(plugin.rootPath);
    } catch {
      digest = undefined;
    }
    if (!digest || digest !== grant.installDigest) continue;
    for (const contribution of plugin.contributions ?? []) {
      if (contribution.kind !== "skill") continue;
      paths.push(join(plugin.rootPath, contribution.path));
    }
  }
  return paths;
}

interface GrantedPluginEntry {
  plugin: PluginMetadata;
  grant: PluginCapabilityGrantRecord;
  /** 当前安装树根：插件根或安装记录里的 installPath。 */
  rootPath: string;
  installDigest: string;
  installIdentity?: string;
}

/**
 * 启用、已授权且安装树摘要仍一致的插件。能力绑定与工具发现共用同一判定，
 * 避免两条路径对「已授权」给出不同答案。
 */
function grantedPlugins(
  context: ZCodeProtocolAgentServerContext,
  cwd: string,
): {
  entries: GrantedPluginEntry[];
  storageRoot: string;
} {
  const configResult = createConfig({ env: context.deps.env, workingDirectory: cwd });
  const storageRoot = getPluginStorageRoot(
    getCliStorageRoot(resolvePath(configResult.config.storage.dir)),
  );
  const outcome = resolveZCodePlugins({
    configResult,
    logger: context.logger,
    workingDirectory: cwd,
  });
  const records = new Map(
    listInstalledPluginRecords(storageRoot).map((record) => [record.id, record]),
  );
  const grants = readPluginCapabilityGrants(storageRoot);
  const entries: GrantedPluginEntry[] = [];
  for (const plugin of outcome.plugins) {
    if (!plugin.enabled) continue;
    const grant = grants.plugins[plugin.id];
    if (!grant || (plugin.contributions ?? []).length === 0) continue;
    const record = records.get(plugin.id);
    const rootPath = plugin.rootPath || record?.installPath || "";
    // 授权绑定安装内容：摘要不一致（升级/被改）时不装配，等用户重新确认。
    let digest: string | undefined;
    try {
      digest = computePluginInstallDigest(rootPath);
    } catch {
      digest = undefined;
    }
    if (!digest || digest !== grant.installDigest) continue;
    // 本机导入：staging 时写入的摘要必须等于当前安装树摘要，否则内容已被换掉。
    if (
      record?.marketplace === PICODE_LOCAL_PLUGIN_MARKETPLACE &&
      readLocalPluginInstallDigest(record.source) !== digest
    ) {
      continue;
    }
    entries.push({
      grant, installDigest: digest, plugin, rootPath,
      ...(record && grant.ui ? { installIdentity: resolvePluginInstallIdentity(record) } : {}),
    });
  }
  return { entries, storageRoot };
}

function isPathInside(rootPath: string, targetPath: string): boolean {
  const rel = relative(rootPath, targetPath);
  return rel.length > 0 && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/** 入口必须是插件根内、经 realpath 后仍成立的常规 `.mjs` 文件。 */
async function resolvePluginToolEntry(input: {
  entry: string;
  rootPath: string;
}): Promise<{ entryPath: string; rootPath: string } | undefined> {
  if (!input.rootPath) return undefined;
  try {
    const rootPath = await realpath(input.rootPath);
    const entryPath = await realpath(join(rootPath, input.entry));
    if (!isPathInside(rootPath, entryPath)) return undefined;
    return (await stat(entryPath)).isFile() ? { entryPath, rootPath } : undefined;
  } catch {
    // 入口缺失、链接越界或读到异常都按不可执行处理，不向调用方解释猜测。
    return undefined;
  }
}

/** 每个请求前的同步复核：入口在根外、被换成目录或消失都返回 false。 */
function isPluginToolEntryUsable(binding: NativePluginToolBinding): boolean {
  if (!binding.entryPath.toLowerCase().endsWith(".mjs")) return false;
  try {
    const rootPath = realpathSync(binding.rootPath);
    const entryPath = realpathSync(binding.entryPath);
    if (!isPathInside(rootPath, entryPath)) return false;
    return statSync(entryPath).isFile();
  } catch {
    return false;
  }
}

/**
 * 发现时记录的根与入口必须仍是 realpath 后的同一对路径：
 * 调用前换链接、换目录或越界都拒绝，剩下的才值得重算整树。
 */
async function isPluginToolEntryCanonical(binding: NativePluginToolBinding): Promise<boolean> {
  if (!binding.entryPath.toLowerCase().endsWith(".mjs")) return false;
  try {
    const rootPath = await realpath(binding.rootPath);
    const entryPath = await realpath(binding.entryPath);
    if (rootPath !== binding.rootPath || entryPath !== binding.entryPath) return false;
    if (!isPathInside(rootPath, entryPath)) return false;
    return (await stat(entryPath)).isFile();
  } catch {
    return false;
  }
}

/** 授权与本地来源标记的同步快照，用于异步重算前后比对。 */
interface NativeToolAuthority {
  capabilities: string;
  epoch: number;
  installDigest: string;
  localMarker?: string;
}

function readNativeToolAuthority(
  binding: NativePluginToolBinding,
  grant = binding.storageRoot
    ? readPluginCapabilityGrants(binding.storageRoot).plugins[binding.pluginId]
    : undefined,
): NativeToolAuthority | undefined {
  if (binding.kind==="toolInteraction" || !grant || grant.epoch !== binding.epoch) return undefined;
  if (!grant.capabilities.includes(binding.kind)) return undefined;
  if (grant.installDigest !== binding.installDigest) return undefined;
  let localMarker: string | undefined;
  if (grant.sourceKind === "local") {
    const record = listInstalledPluginRecords(binding.storageRoot).find(
      (installed) => installed.id === binding.pluginId,
    );
    if (record?.marketplace !== PICODE_LOCAL_PLUGIN_MARKETPLACE) return undefined;
    localMarker = readLocalPluginInstallDigest(record.source);
    if (localMarker !== binding.installDigest) return undefined;
  }
  return {
    capabilities: [...grant.capabilities].sort().join(","),
    epoch: grant.epoch,
    installDigest: grant.installDigest,
    ...(localMarker ? { localMarker } : {}),
  };
}

function sameNativeToolAuthority(a: NativeToolAuthority, b: NativeToolAuthority): boolean {
  return (
    a.epoch === b.epoch &&
    a.installDigest === b.installDigest &&
    a.capabilities === b.capabilities &&
    a.localMarker === b.localMarker
  );
}

export function createPiCapabilityPorts(
  getContext: () => ZCodeProtocolAgentServerContext,
): PiCapabilityPorts {
  const fallbackModelGate = new NativePluginModelCompletionGate();
  const interactionAccess=(b:NativePluginToolBinding,id:string)=>{
    if(b.kind!=="toolInteraction")return false;
    const runtime=getContext().nativePluginRuntime;
    if(id===PLUGIN_TOOL_INTERACTION_IMAGES&&!runtime?.listAssembledContributions(b.workspaceKey).some(p=>p.pluginId===b.pluginId&&p.viewId===b.viewId&&p.contributions.some(ui=>ui.kind==="ui"&&ui.id===b.surfaceId&&ui.capabilities.includes(id))))return false;
    const grant=runtime?.read({pluginId:b.pluginId,workspaceKey:b.workspaceKey,attachmentWorkspaceKey:b.workspaceKey,target:{family:"capability",id,version:1}});
    return !!grant?.granted && grant.epoch===b.epoch && grant.viewId===b.viewId && grant.assemblyId===b.generation && grant.installDigest===b.installDigest;
  };
  return {
    /**
     * 原生插件运行时 owner 的会话生命周期端口：直接转给本进程唯一的 owner。
     * 没有 owner（存储根解析失败或尚未装配）时不提供，链路保持不可用。
     */
    nativePluginRuntimeOwner: {
      openSessionScope(input) {
        return getContext().nativePluginRuntime?.openSessionScope(input);
      },
    },
    async nativePluginPiExtensions(input) {
      const context = getContext();
      const hub = context.pluginGuiHub;
      if (!hub) return { entries: [], dispose: () => undefined };
      const configResult = createConfig({ env: context.deps.env, workingDirectory: input.cwd });
      const storageRoot = getPluginStorageRoot(
        getCliStorageRoot(resolvePath(configResult.config.storage.dir)),
      );
      const workspaceKey = input.workspaceIdentity?.trim() || input.cwd;
      const runtime = context.nativePluginRuntime;
      // 受管入口只接受 authority 的装配结果，失败时不能重新发现并加载已跳过的包。
      const assembled =
        runtime?.storageRoot === storageRoot &&
        (await runtime.prepare({ workspaceKey, workspacePath: input.cwd })) !== "unavailable"
          ? runtime.listAssembledContributions(workspaceKey).flatMap((entry) => {
              if (entry.piExtensions.length === 0) return [];
              const generation = runtime.generationSnapshot(entry.pluginId, workspaceKey);
              const assemblyId = runtime.assemblyId(entry.pluginId, workspaceKey);
              return generation?.viewId === entry.viewId && assemblyId
                ? [{ ...entry, copyId: generation.copyId, assemblyId }]
                : [];
            })
          : [];
      const entries: NativePluginPiExtensionEntry[] = [];
      const cleanups: Array<() => void> = [];
      const pluginConfig = configResult.config.plugins;
      const inlinePlugins =
        pluginConfig.enabled && pluginConfig.dirs.length > 0
          ? resolveZCodePlugins({
              configResult,
              logger: context.logger,
              workingDirectory: input.cwd,
            }).plugins.filter((plugin) => plugin.source === "inline")
          : [];
      if (assembled.length === 0 && inlinePlugins.length === 0) {
        return { entries, dispose: () => undefined };
      }
      const records = new Map(
        listInstalledPluginRecords(storageRoot).map((record) => [record.id, record]),
      );

      for (const plugin of inlinePlugins) {
        if (!plugin.enabled || !plugin.piExtensions?.length || !plugin.rootPath || records.has(plugin.id)) {
          continue;
        }
        try {
          const rootReal = await realpath(plugin.rootPath);
          const resolvedPaths: string[] = [];
          for (const rel of plugin.piExtensions) {
            if (!isValidPluginPiExtensionEntry(rel)) continue;
            const candidate = join(rootReal, rel);
            const linkInfo = await lstat(candidate);
            if (linkInfo.isSymbolicLink() || !linkInfo.isFile()) continue;
            const resolvedEntry = await realpath(candidate);
            if (!isPathInside(rootReal, resolvedEntry)) continue;
            resolvedPaths.push(resolvedEntry);
          }
          if (resolvedPaths.length > 0) {
            const minted = hub.mintSessionHandle({
              pluginId: plugin.id,
              workspaceKey,
              sessionId: input.sessionId,
              readConfig: () =>
                readLayeredPluginConfigSnapshot({
                  ...(context.deps.env ? { env: context.deps.env } : {}),
                  pluginId: plugin.id,
                  storageRoot,
                  ...(plugin.userConfig ? { userConfig: plugin.userConfig } : {}),
                  workspace: {
                    workspacePath: input.cwd,
                    ...(input.workspaceIdentity
                      ? { workspaceIdentity: input.workspaceIdentity }
                      : {}),
                  },
                }),
              withWorkspaceFileLock: (fn) =>
                withScopedWorkspaceFileLock(
                  { storageRoot, workspacePath: input.cwd },
                  fn,
                ),
            });
            cleanups.push(minted.dispose);
            for (const entryPath of resolvedPaths) {
              entries.push({
                pluginId: plugin.id,
                entryPath,
                gui: minted.handle,
                isCurrent: () => {
                  const current = resolveZCodePlugins({
                    configResult: createConfig({ env: context.deps.env, workingDirectory: input.cwd }),
                    logger: context.logger,
                    workingDirectory: input.cwd,
                  }).plugins.find((item) => item.id === plugin.id);
                  return current?.enabled === true && current.rootPath === plugin.rootPath;
                },
              });
            }
          }
        } catch (error) {
          context.logger?.warn("failed to load inline package piExtension", {
            error: error instanceof Error ? error.message : String(error),
            pluginId: plugin.id,
          });
        }
      }

      for (const { pluginId, contributions, piExtensions, viewId, copyId, assemblyId } of assembled) {
        if (!runtime) continue;
        const record = records.get(pluginId);
        if (
          !record ||
          !isCapabilitySourceEligible(
            resolveCapabilitySourceKind(record, ZCODE_OFFICIAL_PLUGIN_MARKETPLACE),
          )
        ) continue;
        try {
          // 会话持有独立租约，但入口与声明必须来自装配时捕获的同一份副本。
          const view = await getPluginInstallView({ pluginId, storageRoot });
          let kept = false;
          try {
            if (view.viewId !== viewId || view.copyId !== copyId) continue;
            const resolvedPaths: string[] = [];
            for (const rel of piExtensions) {
              resolvedPaths.push(await view.resolveExtensionEntry(rel));
            }
            const userConfig = await readNativePluginManifestUserConfig({
              name: record.name,
              pluginId,
              view,
            });
            view.assertCurrent();
            if (runtime.assemblyId(pluginId, workspaceKey) !== assemblyId) {
              continue;
            }
            const declarations = projectDeclaredUiCapabilities(contributions).declarations;
            const minted = hub.mintSessionHandle({
              pluginId,
              workspaceKey,
              sessionId: input.sessionId,
              readConfig: () =>
                readLayeredPluginConfigSnapshot({
                  ...(context.deps.env ? { env: context.deps.env } : {}),
                  pluginId,
                  storageRoot,
                  ...(userConfig ? { userConfig } : {}),
                  workspace: {
                    workspacePath: input.cwd,
                    ...(input.workspaceIdentity
                      ? { workspaceIdentity: input.workspaceIdentity }
                      : {}),
                  },
                }),
              withWorkspaceFileLock: (fn) =>
                withScopedWorkspaceFileLock(
                  { storageRoot, workspacePath: input.cwd },
                  fn,
                ),
              completeModel: async (request, signal) => {
                if("op" in request)throw new NativePluginModelCompleteError("invalid_request","Text request required");
                const gate = context.nativePluginModelGate ?? fallbackModelGate;
                const result=await gate.execute({
                  authorize: () => {
                    view.assertCurrent();
                    const grant = readPluginCapabilityGrants(storageRoot).plugins[pluginId]?.ui;
                    const currentRecord = listInstalledPluginRecords(storageRoot).find(
                      (item) => item.id === pluginId,
                    );
                    if (!currentRecord) {
                      throw new NativePluginModelCompleteError(
                        "capability_denied",
                        "Plugin is not installed",
                      );
                    }
                    const eligible = isCapabilitySourceEligible(
                      resolveCapabilitySourceKind(
                        currentRecord,
                        ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
                      ),
                    );
                    const state = resolvePluginUiCapabilityStates({
                      declarations,
                      ...(grant ? { grant } : {}),
                      eligible,
                      installDigest: view.installDigest,
                      installIdentity: view.installIdentity,
                      workspaceKey,
                    }).find(
                      (entry) =>
                        entry.declaration.id === PLUGIN_UI_APP_MODELS_COMPLETE_CAPABILITY,
                    )?.state;
                    if (state !== "granted") {
                      throw new NativePluginModelCompleteError(
                        "capability_denied",
                        `Capability ${PLUGIN_UI_APP_MODELS_COMPLETE_CAPABILITY} is not granted`,
                      );
                    }
                  },
                  pluginId,
                  request,
                  sessionId: input.sessionId,
                  signal,
                  workspaceKey,
                });
                if(!("text" in result))throw new NativePluginModelCompleteError("invalid_request","Text response required");
                return result;
              },
            });
            cleanups.push(minted.dispose);
            cleanups.push(() => {
              void view.release().catch(() => undefined);
            });
            const isCurrent = () => {
              try {
                view.assertCurrent();
              } catch {
                return false;
              }
              return runtime.assemblyId(pluginId, workspaceKey) === assemblyId;
            };
            const toolInteractions = input.transient ? [] : registeredToolInteractionTargets({
              pluginId,workspaceKey,viewId,generation:assemblyId,contributions,current:isCurrent,read:query=>runtime.read(query),
            });
            for (const entryPath of resolvedPaths) {
              entries.push({ pluginId, entryPath, gui: minted.handle, isCurrent, isModelRegistrationCurrent: isCurrent,toolInteractions });
            }
            kept = true;
          } finally {
            if (!kept) void view.release().catch(() => undefined);
          }
        } catch (error) {
          context.logger?.warn("failed to load package piExtension from install view", {
            error: error instanceof Error ? error.message : String(error),
            pluginId,
          });
        }
      }

      return {
        entries,
        dispose: () => {
          for (const fn of cleanups) {
            try {
              fn();
            } catch {
              // ignore cleanup errors
            }
          }
          if (input.transient) hub.clearSessionState(workspaceKey, input.sessionId);
        },
      };
    },
    async listSubagents(cwd) {
      const context = getContext();
      const configResult = createConfig({
        env: context.deps.env,
        workingDirectory: cwd,
      });
      const loaded = await loadZCodeAgentProfiles({
        logger: context.logger,
        storageRoot: resolvePath(configResult.config.storage.dir),
        workingDirectory: cwd,
      });
      return normalizeAgentProfiles(loaded.profiles, {
        disabledBuiltInNames: loaded.disabledBuiltInNames,
        builtInModelSelectionOverrides: loaded.builtInModelSelectionOverrides,
        builtInToolOverrides: loaded.builtInToolOverrides,
      }).map(toZcodeSubagentProfile);
    },
    canPresentToolInteraction({workspaceKey,sessionId}){
      const runtime=getContext().nativePluginRuntime;
      return !!runtime?.authority.readLease({kind:"session",sessionId,workspaceKey}) && runtime.clientAttachments.hasWorkspaceClient(workspaceKey);
    },
    verifyNativeInteractionImages:b=>interactionAccess(b,PLUGIN_TOOL_INTERACTION_IMAGES),
    async nativePluginTools(cwd,options) {
      const context = getContext();
      const { entries, storageRoot } = grantedPlugins(context, cwd);
      const tools: NativePluginToolBinding[] = [];
      const workspaceKey=options?.workspaceIdentity?.trim()||cwd;
      const runtime=context.nativePluginRuntime;
      const assemblies=runtime?.storageRoot===storageRoot&&await runtime.prepare({workspaceKey,workspacePath:cwd})!=="unavailable"?runtime.listAssembledContributions(workspaceKey):[];
      for(const assembly of assemblies){
        const installed=entries.find(g=>g.plugin.id===assembly.pluginId);
        const grant=runtime?.read({pluginId:assembly.pluginId,workspaceKey,attachmentWorkspaceKey:workspaceKey,target:{family:"capability",id:PLUGIN_TOOL_INTERACTION_RESPOND,version:1}});
        if(!installed||!grant?.granted || grant.viewId!==assembly.viewId || !grant.assemblyId || grant.installDigest!==installed.installDigest)continue;
        for(const entry of assembly.contributions){
          if(entry.kind!=="toolInteraction" || !entry.entry || !entry.tool)continue;
          const path=await resolvePluginToolEntry({entry:entry.entry,rootPath:installed.rootPath});
          if(!path)continue;
          const binding:NativePluginToolBinding={...path,tool:entry.tool,kind:entry.kind,workspaceKey,surfaceId:entry.surfaceId,generation:grant.assemblyId,viewId:grant.viewId,epoch:grant.epoch,installDigest:grant.installDigest,pluginId:grant.pluginId,storageRoot};
          if(interactionAccess(binding,PLUGIN_TOOL_INTERACTION_RESPOND))tools.push(binding);
        }
      }
      for (const granted of entries) {
        for (const contribution of granted.plugin.contributions ?? []) {
          if (!isNativePluginToolContribution(contribution)) continue;
          if (!granted.grant.capabilities.includes(contribution.kind)) continue;
          const resolved = await resolvePluginToolEntry({
            entry: contribution.entry,
            rootPath: granted.rootPath,
          });
          if (!resolved) continue;
          tools.push({
            entryPath: resolved.entryPath,
            epoch: granted.grant.epoch,
            installDigest: granted.installDigest,
            kind: contribution.kind,
            pluginId: granted.plugin.id,
            rootPath: resolved.rootPath,
            storageRoot,
            tool: contribution.tool,
          });
        }
      }
      return tools;
    },
    verifyNativePluginTool(binding) {
      // 每请求的轻量复核：代次、授权摘要与入口形态；重算全树只在调用前做一次。
      return (binding.kind==="toolInteraction"?interactionAccess(binding,PLUGIN_TOOL_INTERACTION_RESPOND):!!readNativeToolAuthority(binding)) && isPluginToolEntryUsable(binding);
    },
    async verifyNativePluginToolInstall(binding) {
      // 发现只核对元数据：调用前必须重算安装树，才能挡住授权后原地改写的内容。
      if(binding.kind==="toolInteraction"){
        if(!interactionAccess(binding,PLUGIN_TOOL_INTERACTION_RESPOND)|| !(await isPluginToolEntryCanonical(binding)))return false;
        const digest=await computePluginInstallDigestAsync(binding.rootPath).catch(()=>undefined);
        return digest===binding.installDigest && interactionAccess(binding,PLUGIN_TOOL_INTERACTION_RESPOND);
      }
      const before = readNativeToolAuthority(binding);
      if (!before) return false;
      if (!(await isPluginToolEntryCanonical(binding))) return false;
      let digest: string;
      try {
        digest = await computePluginInstallDigestAsync(binding.rootPath);
      } catch {
        return false;
      }
      if (digest !== binding.installDigest) return false;
      // 摘要期间授权被撤销或改成别的内容时，前后快照对不上，按失效处理。
      const after = readNativeToolAuthority(binding);
      return !!after && sameNativeToolAuthority(before, after);
    },
    verifyCapabilityBinding(binding) {
      // 模式级只收紧策略（modeBound）面向已启用且受信来源的插件，核验安装记录与摘要未篡改。
      if (binding.modeBound) {
        if (!binding.storageRoot) return true;
        const record = listInstalledPluginRecords(binding.storageRoot).find(
          (installed) => installed.id === binding.pluginId,
        );
        if (!record) return false;
        if (record.marketplace === PICODE_LOCAL_PLUGIN_MARKETPLACE) {
          return readLocalPluginInstallDigest(record.source) === binding.installDigest;
        }
        return isCapabilitySourceEligible(
          resolveCapabilitySourceKind(record, ZCODE_OFFICIAL_PLUGIN_MARKETPLACE),
        );
      }
      // 只核对授权代次与能力集合：安装树摘要已在会话装配时核验，避免每个请求重算全树哈希。
      if (!binding.storageRoot) return false;
      const grant = readPluginCapabilityGrants(binding.storageRoot).plugins[binding.pluginId];
      if (!grant || grant.epoch !== binding.epoch) return false;
      if (!binding.capabilities.every((kind) => grant.capabilities.includes(kind))) return false;
      // 本机导入的重导入会沿用同一条记录与 epoch，只有本地来源标记里的摘要能区分内容；
      // 不比对就会让旧绑定继续服务新落盘的内容（包括重启后的子进程）。
      if (grant.sourceKind !== "local") return true;
      const record = listInstalledPluginRecords(binding.storageRoot).find(
        (installed) => installed.id === binding.pluginId,
      );
      return (
        record?.marketplace === PICODE_LOCAL_PLUGIN_MARKETPLACE &&
        readLocalPluginInstallDigest(record.source) === binding.installDigest
      );
    },
    async listPluginModes(cwd) {
      const context = getContext();
      const configResult = createConfig({ env: context.deps.env, workingDirectory: cwd });
      const storageRoot = getPluginStorageRoot(
        getCliStorageRoot(resolvePath(configResult.config.storage.dir)),
      );
      const outcome = resolveZCodePlugins({
        configResult,
        logger: context.logger,
        workingDirectory: cwd,
      });
      const records = new Map(
        listInstalledPluginRecords(storageRoot).map((record) => [record.id, record]),
      );
      const modes: NativePluginModeEntry[] = [];
      for (const plugin of outcome.plugins) {
        if (!plugin.enabled) continue;
        const modeEntries = (plugin.contributions ?? []).filter(isPluginModeContribution);
        if (modeEntries.length === 0) continue;
        const record = records.get(plugin.id);
        let eligible = plugin.source === "inline";
        if (!eligible && record) {
          eligible = isCapabilitySourceEligible(
            resolveCapabilitySourceKind(record, ZCODE_OFFICIAL_PLUGIN_MARKETPLACE),
          );
          // 本地导入插件与 capabilityBindings 保持同一安装树摘要校验，杜绝模式可用而 toolPolicy 静默缺失。
          if (eligible && record.marketplace === PICODE_LOCAL_PLUGIN_MARKETPLACE) {
            const rootPath = plugin.rootPath || record.installPath;
            try {
              const digest = computePluginInstallDigest(rootPath);
              if (readLocalPluginInstallDigest(record.source) !== digest) {
                eligible = false;
              }
            } catch {
              eligible = false;
            }
          }
        }
        if (!eligible) continue;
        const modePolicySet = new Set(
          (plugin.contributions ?? [])
            .filter((c) => isPluginToolPolicyContribution(c) && Boolean(c.whenMode))
            .map((c) => (c as Extract<typeof c, { kind: "toolPolicy" }>).whenMode!),
        );
        for (const entry of modeEntries) {
          modes.push({
            pluginId: plugin.id,
            modeId: entry.modeId,
            exclusive: entry.exclusive,
            ...(entry.exclusiveGroup ? { exclusiveGroup: entry.exclusiveGroup } : {}),
            ...(entry.promptSection ? { promptSection: entry.promptSection } : {}),
            ...(modePolicySet.has(entry.modeId) ? { hasToolPolicy: true } : {}),
          });
        }
      }
      return modes;
    },
    async capabilityBindings(cwd) {
      const context = getContext();
      const { entries, storageRoot } = grantedPlugins(context, cwd);
      const results: NativePluginCapabilityBinding[] = entries.flatMap(({ plugin, grant, installDigest }) => {
        if (!grant.capabilities.includes("toolPolicy")) return [];
        const contributions = (plugin.contributions ?? []).filter(
          (c) => isPluginToolPolicyContribution(c) && !c.whenMode,
        );
        if (!contributions.length) return [];
        return [
          {
            capabilities: ["toolPolicy"],
            contributions,
            epoch: grant.epoch,
            installDigest,
            pluginId: plugin.id,
            storageRoot,
          },
        ];
      });
      // 模式绑定（whenMode）的只收紧 toolPolicy 随已启用且受信来源的插件加载，避免本地导入模式插件 fail-open。
      const configResult = createConfig({ env: context.deps.env, workingDirectory: cwd });
      const outcome = resolveZCodePlugins({
        configResult,
        logger: context.logger,
        workingDirectory: cwd,
      });
      const records = new Map(
        listInstalledPluginRecords(storageRoot).map((record) => [record.id, record]),
      );
      for (const plugin of outcome.plugins) {
        if (!plugin.enabled) continue;
        const modePolicies = (plugin.contributions ?? []).filter(
          (c) => isPluginToolPolicyContribution(c) && Boolean(c.whenMode),
        );
        if (modePolicies.length === 0) continue;
        const record = records.get(plugin.id);
        if (plugin.source === "inline") {
          results.push({
            capabilities: ["toolPolicy"],
            contributions: modePolicies,
            epoch: 1,
            installDigest: "",
            modeBound: true,
            pluginId: plugin.id,
          });
          continue;
        }
        if (
          !record ||
          !isCapabilitySourceEligible(
            resolveCapabilitySourceKind(record, ZCODE_OFFICIAL_PLUGIN_MARKETPLACE),
          )
        ) {
          continue;
        }
        const rootPath = plugin.rootPath || record.installPath;
        let digest = "";
        try {
          digest = computePluginInstallDigest(rootPath);
        } catch {
          continue;
        }
        if (
          record.marketplace === PICODE_LOCAL_PLUGIN_MARKETPLACE &&
          readLocalPluginInstallDigest(record.source) !== digest
        ) {
          continue;
        }
        results.push({
          capabilities: ["toolPolicy"],
          contributions: modePolicies,
          epoch: 1,
          installDigest: digest,
          modeBound: true,
          pluginId: plugin.id,
          storageRoot,
        });
      }
      return results;
    },
  };
}
