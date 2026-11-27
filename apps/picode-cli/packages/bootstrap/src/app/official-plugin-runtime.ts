import { lstatSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
  ZCODE_PLUGIN_HOST_COMMAND,
  type McpServerConfig,
} from "@picode/contracts";
import {
  PICODE_PLUGIN_MANIFEST_PATH,
  ZCODE_PLUGIN_ID_ENV_KEY,
  ZCODE_PLUGIN_MANIFEST_PATH,
} from "@picode/shared";
import {
  createOfficialPluginCacheRetryBudget,
  type OfficialPluginCacheRetryBudget,
  writeTextFileAtomicallyWithRetry,
} from "./official-plugin-cache-fs.js";

type SeaModule = typeof import("node:sea");

const MCP_SERVER_RELATIVE_PATH = ["dist", "mcp", "server.js"] as const;
export const OFFICIAL_PLUGIN_MANIFEST_PATHS = [
  PICODE_PLUGIN_MANIFEST_PATH,
  ZCODE_PLUGIN_MANIFEST_PATH,
] as const;

export function findOfficialPluginManifestPath(rootPath: string): string | undefined {
  // 只有新版清单不存在时才尝试旧位置，避免无效的新清单被旧清单掩盖。
  for (const relativePath of OFFICIAL_PLUGIN_MANIFEST_PATHS) {
    const manifestPath = join(rootPath, relativePath);
    if (lstatSync(manifestPath, { throwIfNoEntry: false })) return manifestPath;
  }
  return undefined;
}

export function createBundledMcpRuntimeConfig(input: {
  cwd: string;
  env?: Record<string, string>;
  relativeServerPath?: readonly string[];
  rootPath: string;
  timeoutMs?: number;
}): McpServerConfig | undefined {
  const hostPrefixArgs = officialPluginHostPrefixArgs();
  if (!hostPrefixArgs) return undefined;
  return {
    args: [
      ...hostPrefixArgs,
      join(input.rootPath, ...(input.relativeServerPath ?? MCP_SERVER_RELATIVE_PATH)),
    ],
    command: process.execPath,
    cwd: input.cwd,
    env: {
      ...input.env,
      // 桌面打包态 process.execPath 是 PiCode Helper；缺少 Node 模式会误进 Electron main。
      ELECTRON_RUN_AS_NODE: "1",
    },
    timeoutMs: input.timeoutMs,
    type: "stdio",
  };
}

interface OfficialRuntimeManifestInput {
  pluginName: string;
  retryBudget?: OfficialPluginCacheRetryBudget;
  rootPath: string;
  runtimeRootPath?: string;
}

export class InvalidOfficialPluginManifestError extends Error {
  readonly code = "ZCODE_PLUGIN_SEED_INVALID_MANIFEST";
}

export function readOfficialPluginManifest(rootPath: string, pluginName: string) {
  const manifestPath = findOfficialPluginManifestPath(rootPath);
  if (!manifestPath) {
    throw new InvalidOfficialPluginManifestError(
      `Missing ${pluginName} plugin manifest in ${rootPath}`,
    );
  }
  const currentContents = readFileSync(manifestPath, "utf8");
  let manifest: unknown;
  try {
    manifest = JSON.parse(currentContents);
  } catch {
    throw new InvalidOfficialPluginManifestError(
      `Official plugin manifest has invalid JSON: ${manifestPath}`,
    );
  }
  if (!isRecord(manifest) || manifest.name !== pluginName) {
    throw new InvalidOfficialPluginManifestError(
      `Official plugin manifest must be an object with name "${pluginName}": ${manifestPath}`,
    );
  }
  const mcpServers = manifest.mcpServers;
  if (mcpServers !== undefined && !isMcpServerMap(mcpServers)) {
    throw new InvalidOfficialPluginManifestError(
      `Official plugin manifest has invalid mcpServers: ${manifestPath}`,
    );
  }
  return { currentContents, manifest, manifestPath, mcpServers };
}

export function isOfficialPluginRuntimeManifestCurrent(input: {
  pluginName: string;
  rootPath: string;
  runtimeRootPath?: string;
}): boolean {
  try {
    const { currentContents, manifest, mcpServers } = readOfficialPluginManifest(
      input.rootPath,
      input.pluginName,
    );
    if (mcpServers === undefined) return true;
    const hostPrefixArgs = officialPluginHostPrefixArgs();
    if (!hostPrefixArgs) return true;
    for (const mcpServer of Object.values(mcpServers)) {
      const mcpServerEnv = isRecord(mcpServer.env) ? mcpServer.env : {};
      mcpServer.command = process.execPath;
      mcpServer.args = [
        ...hostPrefixArgs,
        join(input.runtimeRootPath ?? input.rootPath, ...MCP_SERVER_RELATIVE_PATH),
      ];
      mcpServer.env = {
        ...mcpServerEnv,
        ELECTRON_RUN_AS_NODE: "1",
        [ZCODE_PLUGIN_ID_ENV_KEY]: `${input.pluginName}@${ZCODE_OFFICIAL_PLUGIN_MARKETPLACE}`,
      };
    }
    return `${JSON.stringify(manifest, null, 2)}\n` === currentContents;
  } catch {
    return false;
  }
}

export function writeOfficialPluginRuntimeManifest(input: OfficialRuntimeManifestInput): void {
  const { currentContents, manifest, manifestPath, mcpServers } = readOfficialPluginManifest(
    input.rootPath,
    input.pluginName,
  );
  // skill-only / command-only 类型的 official plugin 不带 mcpServers，直接跳过 rewrite。
  if (mcpServers === undefined) return;
  const hostPrefixArgs = officialPluginHostPrefixArgs();
  if (!hostPrefixArgs) return;

  // 保留对其他历史 official plugin MCP 的通用重写；zcode-cua 当前是 skill/SDK-only，
  // 不会进入这个分支，也不会生成独立的 CUA MCP server。
  for (const mcpServer of Object.values(mcpServers)) {
    const mcpServerEnv = isRecord(mcpServer.env) ? mcpServer.env : {};
    mcpServer.command = process.execPath;
    mcpServer.args = [
      ...hostPrefixArgs,
      join(input.runtimeRootPath ?? input.rootPath, ...MCP_SERVER_RELATIVE_PATH),
    ];
    mcpServer.env = {
      ...mcpServerEnv,
      // 桌面打包态的 process.execPath 是 PiCode Helper。
      // 官方插件 MCP server 缺少 Node 模式 env 时会误进 Electron main，触发 deep-link 注册等桌面副作用。
      ELECTRON_RUN_AS_NODE: "1",
      // 权威写入插件身份（pluginName@marketplace，来自本地 plugin registry，manifest/user env 不可覆盖）。
      // 其他 official plugin 仍带上不可伪造的 plugin identity；CUA broker 凭据由 shared
      // node_repl 的可信配置注入，不再写入独立 server。
      [ZCODE_PLUGIN_ID_ENV_KEY]: `${input.pluginName}@${ZCODE_OFFICIAL_PLUGIN_MARKETPLACE}`,
    };
  }

  const nextContents = `${JSON.stringify(manifest, null, 2)}\n`;
  // 启动时无条件 rename 同内容的 plugin.json 会放大 Windows 杀毒/索引器
  // 的短暂文件占用。字节完全一致时不触碰文件；真正有更新时仍保持原子的失败语义。
  if (nextContents === currentContents) return;
  writeTextFileAtomicallyWithRetry(
    manifestPath,
    nextContents,
    input.retryBudget ?? createOfficialPluginCacheRetryBudget(),
  );
}

export function officialPluginHostPrefixArgs(): string[] | undefined {
  if (isSeaRuntime()) return [ZCODE_PLUGIN_HOST_COMMAND];

  const entrypoint = process.argv[1];
  if (!entrypoint) return undefined;

  return [...process.execArgv, resolve(entrypoint), ZCODE_PLUGIN_HOST_COMMAND];
}

function isSeaRuntime(): boolean {
  const getBuiltinModule = process.getBuiltinModule as ((id: "node:sea") => SeaModule) | undefined;
  try {
    return getBuiltinModule?.("node:sea").isSea() === true;
  } catch {
    return false;
  }
}

function isMcpServerMap(value: unknown): value is Record<string, Record<string, unknown>> {
  return isRecord(value) && Object.values(value).every(isRecord);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
