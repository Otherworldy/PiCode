import { ensureAppDataDir } from "@picode/shared/node";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createConfig, resolvePath } from "@picode/adapters/config";
import {
  computePluginInstallDigest,
  listInstalledPluginRecords,
  PICODE_LOCAL_PLUGIN_MARKETPLACE,
  readLocalPluginInstallDigest,
  readPluginCapabilityGrants,
} from "@picode/adapters/plugins";
import { contributionKinds, pluginMcpServerName, type PluginContributionKind } from "@picode/contracts";
import { resolveZCodePlugins } from "../plugins.js";
import { normalizeAgentProfiles } from "@picode/core";
import { type Logger, type McpServerConfig } from "@picode/contracts";
import { toZcodeSubagentProfile, type PiCapabilityPorts } from "@picode/pi-host";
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
    const raw = JSON.parse(readFileSync(join(ensureAppDataDir(home), "v2", "setting.json"), "utf8")) as {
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
  // 连接名不带来源：归属必须随 server 一起交给宿主，否则能力绑定只能按名字猜。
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

export function createPiCapabilityPorts(
  getContext: () => ZCodeProtocolAgentServerContext,
): PiCapabilityPorts {
  return {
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
        builtInModelSelectionOverrides: loaded.builtInModelSelectionOverrides,
        builtInToolOverrides: loaded.builtInToolOverrides,
      }).map(toZcodeSubagentProfile);
    },
    verifyCapabilityBinding(binding) {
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
    async capabilityBindings(cwd) {
      const context = getContext();
      const configResult = createConfig({
        env: context.deps.env,
        workingDirectory: cwd,
      });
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
      const bindings = [];
      for (const plugin of outcome.plugins) {
        if (!plugin.enabled) continue;
        const grant = grants.plugins[plugin.id];
        const contributions = plugin.contributions ?? [];
        if (!grant || contributions.length === 0) continue;
        // 授权绑定安装内容：摘要不一致（升级/被改）时不装配，等用户重新确认。
        let digest: string | undefined;
        try {
          digest = computePluginInstallDigest(plugin.rootPath || records.get(plugin.id)?.installPath || "");
        } catch {
          digest = undefined;
        }
        if (!digest || digest !== grant.installDigest) continue;
        // 本机导入：staging 时写入的摘要必须等于当前安装树摘要，否则内容已被换掉。
        const record = records.get(plugin.id);
        if (
          record?.marketplace === PICODE_LOCAL_PLUGIN_MARKETPLACE &&
          readLocalPluginInstallDigest(record.source) !== digest
        ) {
          continue;
        }
        const declared = new Set(contributionKinds(contributions));
        const capabilities: PluginContributionKind[] = grant.capabilities.filter((kind) =>
          declared.has(kind),
        );
        if (capabilities.length === 0) continue;
        const servers = new Set<string>();
        for (const contribution of contributions) {
          if (contribution.server) {
            servers.add(pluginMcpServerName(plugin.name, contribution.server));
          }
        }
        for (const serverName of servers) {
          // 连接名不含来源：同名插件撞名时只给归属者装配，否则授权会挂到别人的进程上。
          if (outcome.mcpServerOwners[serverName] !== plugin.id) continue;
          bindings.push({
            capabilities,
            contributions,
            epoch: grant.epoch,
            installDigest: digest,
            pluginId: plugin.id,
            serverName,
            storageRoot,
          });
        }
      }
      return bindings;
    },
  };
}
