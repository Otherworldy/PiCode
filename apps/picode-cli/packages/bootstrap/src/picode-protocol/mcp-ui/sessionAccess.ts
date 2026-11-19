import { legacyApp } from "../session-owner.js";
import type { ZCodeProtocolSessionRecord } from "../server-types.js";
import type { McpUiPluginScope, McpUiSessionAccess } from "./contract.js";
import {
  createHostedMcpUiSessionAccess,
  hostedMcpUiSnapshot,
  onHostedMcpUiConnectionInvalidated,
} from "./hostedAccess.js";
import { mcpUiInstances } from "./instances.js";

/** 打开页面前的连接快照：Pi 会话用会话自己的连接，旧会话仍走 Core bridge。 */
export function mcpUiConnectionSnapshot(
  record: ZCodeProtocolSessionRecord,
  serverName: string,
): { identity: string; generation: number } | null {
  return record.hosted
    ? hostedMcpUiSnapshot(record.hosted, serverName)
    : legacyApp(record).getMcpAppConnectionSnapshot(serverName);
}

/** 连接失效监听：Pi 会话在 tap 关闭时关页面，不等下一次调用。 */
export function onMcpUiConnectionInvalidated(
  record: ZCodeProtocolSessionRecord,
  serverName: string,
  listener: () => void,
): () => void {
  return record.hosted
    ? onHostedMcpUiConnectionInvalidated(record.hosted, serverName, listener)
    : legacyApp(record).onMcpAppConnectionInvalidated(serverName, listener);
}

export function createMcpUiSessionAccess(
  record: ZCodeProtocolSessionRecord,
  scope: McpUiPluginScope,
): McpUiSessionAccess {
  if (record.hosted) return createHostedMcpUiSessionAccess({ scope, session: record.hosted });
  return createLegacyMcpUiSessionAccess(record, scope);
}

/**
 * 把 session record 收窄成处理器需要的最小视图。归属真相是本 session 的 MCP server 表
 * （插件 server 与普通 MCP server 同一张表），任何已配置的 server 都能渲染 MCP App。
 */
function createLegacyMcpUiSessionAccess(
  record: ZCodeProtocolSessionRecord,
  scope: McpUiPluginScope,
): McpUiSessionAccess {
  const validate = () =>
    mcpUiInstances.validate(
      scope.instance,
      scope,
      mcpUiConnectionSnapshot(record, scope.serverName),
    );
  const guard = async <T>(
    run: (signal: AbortSignal) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> => {
    const current = validate();
    const combined = signal
      ? AbortSignal.any([signal, current.cancel.signal])
      : current.cancel.signal;
    combined.throwIfAborted();
    const result = await run(combined);
    validate();
    combined.throwIfAborted();
    return result;
  };
  return {
    hasMcpServer: async (serverName) =>
      guard(async () => Object.hasOwn(await legacyApp(record).listMcpServers(), serverName)),
    getToolVisibility: (serverName, toolName) =>
      guard(() => legacyApp(record).getMcpToolVisibility(serverName, toolName)),
    readResource: (serverName, uri, options) =>
      guard(
        (signal) => legacyApp(record).readMcpResource(serverName, uri, { signal }),
        options?.signal,
      ),
    callTool: (serverName, toolName, args, options) =>
      guard(async (signal) => {
        const pin = mcpUiInstances.retain(scope.instance.token, "ui-call");
        try {
          return await legacyApp(record).callMcpToolForUi(serverName, toolName, args, { signal });
        } finally {
          pin.release();
        }
      }, options?.signal),
    readResourceForUi: (serverName, uri, options) =>
      guard(
        (signal) => legacyApp(record).readMcpResourceForUi(serverName, uri, { signal }),
        options?.signal,
      ),
    listResourcesForUi: (serverName, cursor, options) =>
      guard(
        (signal) => legacyApp(record).listMcpResourcesForUi(serverName, cursor, { signal }),
        options?.signal,
      ),
    listResourceTemplatesForUi: (serverName, cursor, options) =>
      guard(
        (signal) => legacyApp(record).listMcpResourceTemplatesForUi(serverName, cursor, { signal }),
        options?.signal,
      ),
    subscribeResourceForUi: (serverName, uri, subscriberKey, options) =>
      guard(
        (signal) =>
          legacyApp(record).subscribeMcpResourceForUi(serverName, uri, subscriberKey, { signal }),
        options?.signal,
      ),
    unsubscribeResourceForUi: (serverName, uri, subscriberKey, options) =>
      guard(
        (signal) =>
          legacyApp(record).unsubscribeMcpResourceForUi(serverName, uri, subscriberKey, { signal }),
        options?.signal,
      ),
  };
}
