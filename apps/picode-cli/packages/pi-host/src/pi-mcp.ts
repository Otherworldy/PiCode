import { homedir } from "node:os";
import { resolve } from "node:path";
import type { LoadedMcpConfig, McpServerConfig, McpTransportFactory } from "@earendil-works/pi-coding-agent";
import {
  StdioTransport,
  StreamableHttpTransport,
  type JsonRpcMessage,
  type JsonRpcRequest,
  type McpTransport,
} from "@earendil-works/pi-mcp";
import { readPiMcpServers, toPiStoredMcpServer } from "@picode/shared/node";
import {
  createTappedTransport,
  type McpTapRegistry,
} from "./mcp-connection-tap.js";

const NODE_REPL = "node_repl";
export const PLUGIN_MCP_FACTORY = "picode-plugin-mcp";

export interface PiMcpRuntimeServer {
  name: string;
  config: Record<string, unknown>;
  /**
   * 连接归属的 `pluginId`。连接名不含来源，同名插件会撞名；宿主拿到它才能确认
   * 这条连接真的是这个插件起的，而不是把授权挂到别人的进程上。非插件 server 没有。
   */
  owner?: string;
}

export interface PiMcpCompat {
  runtimeServers(input: { cwd: string; sessionId: string }): Promise<PiMcpRuntimeServer[]>;
  outgoingMeta?(input: {
    serverName: string;
    config: Record<string, unknown>;
    sessionId: string;
  }): Promise<Record<string, unknown> | undefined>;
  officialFetch?(input: {
    serverName: string;
    config: Record<string, unknown>;
  }): typeof fetch | undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function expandHome(value: string): string {
  if (value === "~") return homedir();
  if (value.startsWith("~/") || (process.platform === "win32" && value.startsWith("~\\"))) {
    return resolve(homedir(), value.slice(2));
  }
  return value;
}

/** `${NAME}` from the environment. A leading `!` is left as-is; Pi would shell it. */
function expandValue(value: string): string {
  return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_match, name: string) => process.env[name] ?? "");
}

function stringRecord(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) return undefined;
  const record: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === "string") record[key] = expandValue(item);
  }
  return record;
}

function isOfficialHttp(config: Record<string, unknown>): boolean {
  return (
    typeof config.url === "string" && isRecord(config.auth) && config.auth.type === "zcode_official"
  );
}

function sessionMeta(sessionId: string): Record<string, unknown> {
  const requestContext = { session_id: sessionId };
  return { ...requestContext, "com.zcode/request-context": requestContext };
}

/** node_repl's SDK speaks the 2026-07-28 envelope. Pi's client stops at 2025-11-25. */
const NODE_REPL_ENVELOPE: Record<string, unknown> = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": { name: "zcode", version: "0" },
  "io.modelcontextprotocol/clientCapabilities": {},
};

function isRequest(message: JsonRpcMessage): message is JsonRpcRequest {
  return "method" in message && "id" in message;
}

function wrapMeta(
  inner: McpTransport,
  attach: (message: JsonRpcMessage) => Promise<JsonRpcMessage>,
  answerInitialize = false,
): McpTransport {
  const listeners = new Set<(message: JsonRpcMessage) => void>();
  return {
    start: () => inner.start(),
    close: () => inner.close(),
    send: async (message) => {
      // The 2026 server has no initialize method. Answer Pi locally, then stamp later calls.
      if (answerInitialize && isRequest(message) && message.method === "initialize") {
        const response: JsonRpcMessage = {
          jsonrpc: "2.0",
          id: message.id,
          result: {
            protocolVersion: "2025-11-25",
            capabilities: { tools: {} },
            serverInfo: { name: NODE_REPL, version: "0" },
          },
        };
        for (const listener of listeners) listener(response);
        return;
      }
      await inner.send(await attach(message));
    },
    onMessage: (listener) => {
      listeners.add(listener);
      const stop = inner.onMessage(listener);
      return () => {
        listeners.delete(listener);
        stop();
      };
    },
    onError: (listener) => inner.onError(listener),
    onClose: (listener) => inner.onClose(listener),
    setProtocolVersion: inner.setProtocolVersion?.bind(inner),
  };
}

/**
 * Windows 上这个包会拉起 npx、cmd 和 watchdog。没点到浏览器就不该在 session_start 起这串进程。
 * direct 工具必须出现在第一轮请求里，所以不推迟。
 */
export function isLazyChromeDevtoolsConfig(config: Record<string, unknown>): boolean {
  if (config.enabled === false || config.exposure === "direct") return false;
  const toolExposure = config.toolExposure;
  if (isRecord(toolExposure) && Object.values(toolExposure).includes("direct")) return false;
  const args = Array.isArray(config.args) ? config.args : [];
  return [config.command, ...args].some(
    (part) => typeof part === "string" && part.includes("chrome-devtools-mcp"),
  );
}

export function loadZcodeMcpConfig(agentDir: string, cwd: string): LoadedMcpConfig {
  const loaded = readPiMcpServers(agentDir, cwd);
  return {
    autoEnableCodemode: true,
    errors: loaded.errors,
    projectConfig: resolve(cwd, ".pi", "mcp.json"),
    servers: loaded.servers
      .filter((server) => !isLazyChromeDevtoolsConfig(server.config))
      .map((server) => ({
        name: server.name,
        config: server.config as unknown as McpServerConfig,
        source: server.scope === "project" ? "project" : "global",
        scope: server.scope,
      })),
  };
}

export function loadLazyChromeDevtoolsServers(
  agentDir: string,
  cwd: string,
): Array<{ name: string; config: McpServerConfig }> {
  return readPiMcpServers(agentDir, cwd)
    .servers.filter((server) => isLazyChromeDevtoolsConfig(server.config))
    .map((server) => ({
      name: server.name,
      config: server.config as unknown as McpServerConfig,
    }));
}

export function createZcodeMcpTransport(input: {
  compat?: PiMcpCompat;
  sessionId: string;
  /** 会话级 tap：在同一个连接上复用 Pi 的 MCP 客户端（不新起服务）。 */
  taps?: McpTapRegistry;
  pluginOwner?(serverName: string): string | undefined;
}): McpTransportFactory {
  return (entry, cwd, authProvider) => {
    const config = entry.config as McpServerConfig & Record<string, unknown>;
    const attach = async (message: JsonRpcMessage): Promise<JsonRpcMessage> => {
      if (!isRequest(message)) return message;
      const extra = await input.compat?.outgoingMeta?.({
        serverName: entry.name,
        config,
        sessionId: input.sessionId,
      });
      const meta = {
        ...(entry.name === NODE_REPL ? NODE_REPL_ENVELOPE : {}),
        ...(entry.name === NODE_REPL ? sessionMeta(input.sessionId) : {}),
        ...extra,
      };
      if (Object.keys(meta).length === 0) return message;
      const params = isRecord(message.params) ? { ...message.params } : {};
      const previous = isRecord(params._meta) ? params._meta : {};
      params._meta = { ...previous, ...meta };
      return { ...message, params };
    };
    // Pi 的 mcp.json 可覆盖同名注册项，只有宿主的内联工厂入口能携带插件归属。
    const owner =
      entry.scope === "extension" && entry.source === `<inline:${PLUGIN_MCP_FACTORY}>`
        ? input.pluginOwner?.(entry.name)
        : undefined;
    const tap = input.taps?.connect(entry.name, owner);
    const finish = (transport: McpTransport): McpTransport =>
      tap ? createTappedTransport({ inner: transport, stamp: attach, tap }) : transport;
    if (typeof config.url === "string") {
      const official = isOfficialHttp(config) ? input.compat?.officialFetch?.({ serverName: entry.name, config }) : undefined;
      const transport = new StreamableHttpTransport({
        url: config.url,
        headers: stringRecord(config.headers),
        ...(official ? { fetch: official } : {}),
        ...(official ? {} : { authProvider }),
      });
      const http =
        entry.name === NODE_REPL || input.compat?.outgoingMeta ? wrapMeta(transport, attach) : transport;
      return finish(http);
    }
    const command = typeof config.command === "string" ? config.command : "";
    const args = Array.isArray(config.args)
      ? config.args.filter((arg): arg is string => typeof arg === "string").map(expandHome)
      : undefined;
    const env = stringRecord(config.env);
    const stdio = new StdioTransport({
      command: expandHome(command),
      ...(args ? { args } : {}),
      cwd: resolve(cwd, expandHome(typeof config.cwd === "string" ? config.cwd : ".")),
      ...(env ? { env } : {}),
      stderr: "pipe",
    });
    return finish(wrapMeta(stdio, attach, entry.name === NODE_REPL));
  };
}

export function registerableMcpServers(
  servers: readonly PiMcpRuntimeServer[],
): Array<{ name: string; config: McpServerConfig; owner?: string }> {
  const registered: Array<{ name: string; config: McpServerConfig; owner?: string }> = [];
  for (const server of servers) {
    // 与 Pi SDK 的 SERVER_NAME 一致：不合法的名字在 `registerMcpServer` 里会让整个
    // extension factory 报错（连正常 server 也装不上），必须在进 Pi 前就滤掉。
    if (!/^[A-Za-z0-9_-]+$/.test(server.name)) continue;
    const config = toPiStoredMcpServer(server.config);
    if (!config || config.enabled === false) continue;
    if (typeof config.command !== "string" && typeof config.url !== "string") continue;
    registered.push({
      name: server.name,
      config: config as unknown as McpServerConfig,
      ...(server.owner ? { owner: server.owner } : {}),
    });
  }
  return registered;
}
