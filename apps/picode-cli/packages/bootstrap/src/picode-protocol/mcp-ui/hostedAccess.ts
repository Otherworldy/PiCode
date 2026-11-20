import type { HostedSession, McpConnectionTap } from "@picode/pi-host";
import type {
  McpUiCallToolResult,
  McpUiListResourcesResult,
  McpUiListResourceTemplatesResult,
  McpUiPluginScope,
  McpUiReadResourceResult,
  McpUiResourceSessionAccess,
  McpUiSessionAccess,
} from "./contract.js";
import { McpUiNotSupportedError, McpUiServerScopeError, McpUiToolAccessError } from "./contract.js";
import { mcpUiInstances } from "./instances.js";

/**
 * Pi 会话的 MCP Apps 通道：复用 Pi 已经建立的同一条 MCP 连接（会话级 tap），
 * 不新起服务、不走旧 Core bridge。归属仍只看 server 是否在本会话已连接。
 */

function tapFor(session: HostedSession, serverName: string): McpConnectionTap | undefined {
  const tap = session.mcpTaps?.get(serverName);
  return tap?.isOpen ? tap : undefined;
}

/** 连接快照：与旧路径同形（identity + generation），但来源是会话自己的连接。 */
export function hostedMcpUiSnapshot(
  session: HostedSession,
  serverName: string,
): { identity: string; generation: number } | null {
  const taps = session.mcpTaps;
  if (!taps || !tapFor(session, serverName)) return null;
  return {
    identity: `${session.sessionId}:${serverName}`,
    generation: taps.generation(serverName),
  };
}

export function onHostedMcpUiConnectionInvalidated(
  session: HostedSession,
  serverName: string,
  listener: () => void,
): () => void {
  const tap = session.mcpTaps?.get(serverName);
  if (!tap) return () => undefined;
  return tap.onClose(listener);
}

function requireTap(session: HostedSession, serverName: string): McpConnectionTap {
  const tap = tapFor(session, serverName);
  if (!tap) throw new McpUiServerScopeError(serverName);
  return tap;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readContents(result: unknown): McpUiReadResourceResult {
  const contents = isRecord(result) && Array.isArray(result.contents) ? result.contents : [];
  return {
    contents: contents
      .filter(isRecord)
      .filter((entry) => typeof entry.uri === "string")
      .map((entry) => ({
        ...(typeof entry.blob === "string" ? { blob: entry.blob } : {}),
        ...(isRecord(entry._meta) ? { _meta: entry._meta } : {}),
        ...(typeof entry.mimeType === "string" ? { mimeType: entry.mimeType } : {}),
        ...(typeof entry.text === "string" ? { text: entry.text } : {}),
        uri: entry.uri as string,
      })),
  };
}

async function listPage(
  session: HostedSession,
  serverName: string,
  method: "resources/list" | "resources/templates/list",
  cursor: string | undefined,
  options?: { signal?: AbortSignal },
): Promise<{ items: unknown[]; nextCursor?: string }> {
  const tap = requireTap(session, serverName);
  let result: unknown;
  try {
    result = await tap.request(method, cursor ? { cursor } : {}, options);
  } catch (error) {
    if ((error as { code?: string }).code === "plugin_capability_error") {
      throw new McpUiNotSupportedError(serverName, method);
    }
    throw error;
  }
  const items = isRecord(result)
    ? method === "resources/list"
      ? result.resources
      : result.resourceTemplates
    : undefined;
  const nextCursor = isRecord(result) && typeof result.nextCursor === "string" ? result.nextCursor : undefined;
  return {
    items: Array.isArray(items) ? items : [],
    ...(nextCursor ? { nextCursor } : {}),
  };
}

export function createHostedMcpUiSessionAccess(input: {
  session: HostedSession;
  scope: McpUiPluginScope;
}): McpUiSessionAccess {
  const { session, scope } = input;
  const validate = () =>
    mcpUiInstances.validate(scope.instance, scope, hostedMcpUiSnapshot(session, scope.serverName));
  const guard = async <T>(
    run: (signal: AbortSignal) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> => {
    const current = validate();
    const combined = signal ? AbortSignal.any([signal, current.cancel.signal]) : current.cancel.signal;
    combined.throwIfAborted();
    const result = await run(combined);
    validate();
    combined.throwIfAborted();
    return result;
  };

  const readResource = async (
    serverName: string,
    uri: string,
    options?: { signal?: AbortSignal },
  ): Promise<McpUiReadResourceResult> =>
    readContents(await requireTap(session, serverName).request("resources/read", { uri }, options));

  const listResourcesForUi = async (
    serverName: string,
    cursor: string | undefined,
    options?: { signal?: AbortSignal },
  ): Promise<McpUiListResourcesResult> => {
    const page = await listPage(session, serverName, "resources/list", cursor, options);
    return {
      resources: page.items as McpUiListResourcesResult["resources"],
      ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
    };
  };

  const listResourceTemplatesForUi = async (
    serverName: string,
    cursor: string | undefined,
    options?: { signal?: AbortSignal },
  ): Promise<McpUiListResourceTemplatesResult> => {
    const page = await listPage(session, serverName, "resources/templates/list", cursor, options);
    return {
      resourceTemplates: page.items as McpUiListResourceTemplatesResult["resourceTemplates"],
      ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
    };
  };

  const subscribeResourceForUi = async (
    serverName: string,
    uri: string,
    _subscriberKey: string,
    options?: { signal?: AbortSignal },
  ): Promise<void> => {
    const already = hostedSubscribedUris(scope.instance.token).includes(uri);
    await requireTap(session, serverName).request("resources/subscribe", { uri }, options);
    if (!already) trackHostedSubscription(scope.instance.token, uri);
  };

  const unsubscribeResourceForUi = async (
    serverName: string,
    uri: string,
    _subscriberKey: string,
    options?: { signal?: AbortSignal },
  ): Promise<void> => {
    await requireTap(session, serverName).request("resources/unsubscribe", { uri }, options);
    const uris = hostedSubscriptions.get(scope.instance.token);
    uris?.delete(uri);
  };

  return {
    hasMcpServer: async (serverName) => Boolean(tapFor(input.session, serverName)),
    getToolVisibility: async (serverName, toolName) => {
      const tap = requireTap(session, serverName);
      const listed = await tap.request("tools/list", {});
      const tools = isRecord(listed) && Array.isArray(listed.tools) ? listed.tools : [];
      const tool = tools.find(
        (entry): entry is Record<string, unknown> => isRecord(entry) && entry.name === toolName,
      );
      if (!tool) return null;
      const meta = isRecord(tool._meta) ? tool._meta : undefined;
      const ui = meta && isRecord(meta.ui) ? meta.ui : undefined;
      const visibility = ui && Array.isArray(ui.visibility) ? ui.visibility : undefined;
      if (!visibility) return ["model", "app"];
      return visibility.filter(
        (entry): entry is "model" | "app" => entry === "model" || entry === "app",
      );
    },
    readResource: (serverName, uri, options) =>
      guard((signal) => readResource(serverName, uri, { signal }), options?.signal),
    callTool: async (serverName, toolName, args, options) => {
      const tap = requireTap(session, serverName);
      return guard(async (signal) => {
        const visibility = await tap.request("tools/list", {});
        const tools = isRecord(visibility) && Array.isArray(visibility.tools) ? visibility.tools : [];
        const tool = tools.find(
          (entry): entry is Record<string, unknown> => isRecord(entry) && entry.name === toolName,
        );
        if (!tool) throw new McpUiToolAccessError("tool_not_found", serverName, toolName);
        const meta = isRecord(tool._meta) ? tool._meta : undefined;
        const ui = meta && isRecord(meta.ui) ? meta.ui : undefined;
        const visibilityList = ui && Array.isArray(ui.visibility) ? ui.visibility : undefined;
        if (visibilityList && !visibilityList.includes("app")) {
          throw new McpUiToolAccessError("tool_not_app_visible", serverName, toolName);
        }
        const pin = mcpUiInstances.retain(scope.instance.token, "ui-call");
        try {
          const result = await tap.request(
            "tools/call",
            { arguments: args ?? {}, name: toolName },
            { signal },
          );
          if (!isRecord(result)) return { content: [] };
          return {
            content: Array.isArray(result.content)
              ? (result.content.filter(isRecord) as McpUiCallToolResult["content"])
              : [],
            ...(result.structuredContent !== undefined
              ? { structuredContent: result.structuredContent }
              : {}),
            ...(result.isError === true ? { isError: true } : {}),
            ...(isRecord(result._meta) ? { _meta: result._meta } : {}),
          };
        } finally {
          pin.release();
        }
      }, options?.signal);
    },
    readResourceForUi: (serverName, uri, options) =>
      guard((signal) => readResource(serverName, uri, { signal }), options?.signal),
    listResourcesForUi: (serverName, cursor, options) =>
      guard((signal) => listResourcesForUi(serverName, cursor, { signal }), options?.signal),
    listResourceTemplatesForUi: (serverName, cursor, options) =>
      guard(
        (signal) => listResourceTemplatesForUi(serverName, cursor, { signal }),
        options?.signal,
      ),
    subscribeResourceForUi: (serverName, uri, subscriberKey, options) =>
      guard(
        (signal) => subscribeResourceForUi(serverName, uri, subscriberKey, { signal }),
        options?.signal,
      ),
    unsubscribeResourceForUi: (serverName, uri, subscriberKey, options) =>
      guard(
        (signal) => unsubscribeResourceForUi(serverName, uri, subscriberKey, { signal }),
        options?.signal,
      ),
  } satisfies McpUiSessionAccess & McpUiResourceSessionAccess;
}
/**
 * 订阅登记：Pi 会话没有 adapter 转发 `resources/updated`，宿主自己在会话连接上监听。
 * 每个 uri 只向插件发一次 unsubscribe（按实例计数），实例关闭时释放自己的订阅。
 */
const hostedSubscriptions = new Map<string, Set<string>>();

export function releaseHostedSubscriptions(instanceToken: string): void {
  const uris = hostedSubscriptions.get(instanceToken);
  if (!uris) return;
  hostedSubscriptions.delete(instanceToken);
}

export function trackHostedSubscription(instanceToken: string, uri: string): void {
  const set = hostedSubscriptions.get(instanceToken) ?? new Set<string>();
  set.add(uri);
  hostedSubscriptions.set(instanceToken, set);
}

export function hostedSubscribedUris(instanceToken: string): readonly string[] {
  return [...(hostedSubscriptions.get(instanceToken) ?? [])];
}

/**
 * 把会话连接上的资源通知交给宿主投影。
 * 只有当前实例订阅过的 uri（或 list_changed）才会投递，不认识的直接丢弃。
 */
export function watchHostedResourceNotifications(input: {
  session: HostedSession;
  serverName: string;
  instanceToken: string;
  onEvent: (event: { kind: "list_changed" | "updated"; uri?: string }) => void;
}): () => void {
  const tap = tapFor(input.session, input.serverName);
  if (!tap) return () => undefined;
  const detachUpdated = tap.onNotification("notifications/resources/updated", (params) => {
    const uri = isRecord(params) && typeof params.uri === "string" ? params.uri : undefined;
    if (!uri) return;
    if (!hostedSubscribedUris(input.instanceToken).includes(uri)) return;
    input.onEvent({ kind: "updated", uri });
  });
  const detachChanged = tap.onNotification("notifications/resources/list_changed", () => {
    input.onEvent({ kind: "list_changed" });
  });
  return () => {
    detachUpdated();
    detachChanged();
  };
}
