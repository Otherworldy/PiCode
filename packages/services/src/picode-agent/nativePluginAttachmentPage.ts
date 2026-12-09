import {
  isRemoteWorkspaceIdentity,
  ZCODE_NATIVE_PLUGIN_PAGE_CONTROL_STATUS,
  zcodeNativePluginPageParamsSchema,
  zcodeNativePluginPageQueryApiResultSchema,
  zcodeNativePluginPageReadPreviewSchema,
  zcodeNativePluginPageReadSchema,
  zcodeNativePluginPageResultSchema,
  zcodeNativePluginPageSettingsParamsSchema,
  zcodeNativePluginPageSettingsResultSchema,
  zcodeNativePluginPageTargetSchema,
  zcodeProtocolMethods,
  type ZCodeNativePluginPageRead,
  type ZCodeNativePluginPageReadPreview,
  type ZCodeNativePluginPageResult,
  type ZCodeNativePluginPageSettingsParams,
  type ZCodeNativePluginPageSettingsResult,
  type ZCodeNativePluginPageSettingsTarget,
  type ZCodeNativePluginPageTarget,
  type ZCodeWorkspaceRef,
} from "@picode/shared";
import type { ZCodeProtocolClient } from "./picodeProtocolClient.js";
import { workspaceKeyOf } from "./nativePluginAttachmentScope.js";

const PAGE_UNAVAILABLE = "Plugin page is not available";

export function createNativePluginPageOperations(deps: {
  connectionAttachmentId: string;
  connectionGeneration: number;
  pageTimeout: { timeoutMs: number };
  isDisposed: () => boolean;
  attachWorkspace: (
    workspace: ZCodeWorkspaceRef,
  ) => Promise<{ status: "attached"; hostId?: string } | { status: "error"; code: string }>;
  withPageOwner: <T>(
    workspace: ZCodeNativePluginPageTarget["workspace"],
    request: (client: ZCodeProtocolClient) => Promise<T>,
  ) => Promise<T | undefined>;
}) {
  return {
    async requestPage(
      rawTarget: ZCodeNativePluginPageTarget,
    ): Promise<Exclude<ZCodeNativePluginPageResult, { status: "resource" | "previewGone" }>> {
      const target = zcodeNativePluginPageTargetSchema.safeParse(rawTarget);
      if (!target.success || deps.isDisposed()) throw new Error(PAGE_UNAVAILABLE);
      const { workspace, kind } = target.data;
      if (target.data.kind === "queryApi") {
        if (workspace.remoteSessionId || isRemoteWorkspaceIdentity(workspace.workspaceIdentity ?? "")) {
          return { status: "apiAvailability", availability: { status: "unsupported_route" } };
        }
        const frame = { ...target.data, connectionAttachmentId: deps.connectionAttachmentId, connectionGeneration: deps.connectionGeneration };
        const result = await deps.withPageOwner(workspace, async client => {
          try {
            return await client.request(zcodeProtocolMethods.nativePluginPageQueryApi, frame, zcodeNativePluginPageQueryApiResultSchema, deps.pageTimeout);
          } catch (error) {
            // 旧 CLI 不认识只读方法；超时不是版本证据。两者都不能改试真正的业务调用。
            const missing = typeof error === "object" && error !== null && "code" in error && error.code === -32601;
            return { status: "apiAvailability", availability: { status: missing ? "unsupported_host" : "unknown" } } as const;
          }
        });
        return result ?? { status: "apiAvailability", availability: { status: "stale_binding" } };
      }
      const frame = zcodeNativePluginPageParamsSchema.safeParse({
        ...target.data,
        connectionAttachmentId: deps.connectionAttachmentId,
        connectionGeneration: deps.connectionGeneration,
      });
      if (!frame.success) throw new Error(PAGE_UNAVAILABLE);
      if (kind!=="interactionPage" && kind!=="pageResource" && kind !== "decisionReview" && kind !== "close" && kind !== "recheckCopyText" && kind !== "configureSettingsPage") {
        const outcome = await deps.attachWorkspace({
          ...workspace,
          workspaceKey: workspaceKeyOf(workspace),
        });
        if (outcome.status !== "attached") throw new Error(PAGE_UNAVAILABLE);
      }
      const result = await deps.withPageOwner(workspace, (client) =>
        client.request(
          zcodeProtocolMethods.nativePluginPage,
          frame.data,
          zcodeNativePluginPageResultSchema,
          deps.pageTimeout,
        ),
      );
      if (
        result &&
        result.status !== "resource" &&
        result.status !== "previewGone" &&
        result.status === ZCODE_NATIVE_PLUGIN_PAGE_CONTROL_STATUS[kind]
      ) {
        return result;
      }
      throw new Error(PAGE_UNAVAILABLE);
    },
    async requestPageSettings(
      workspace: ZCodeNativePluginPageTarget["workspace"],
      operation:
        | ZCodeNativePluginPageSettingsTarget
        | Pick<
            Extract<ZCodeNativePluginPageSettingsParams, { action: "offer" }>,
            "action" | "instanceId" | "event"
          >,
    ): Promise<ZCodeNativePluginPageSettingsResult | undefined> {
      if (
        deps.isDisposed() ||
        workspace.remoteSessionId ||
        isRemoteWorkspaceIdentity(workspace.workspaceIdentity ?? "")
      ) {
        return undefined;
      }
      const frame = zcodeNativePluginPageSettingsParamsSchema.safeParse({
        ...operation,
        workspace,
        connectionAttachmentId: deps.connectionAttachmentId,
        connectionGeneration: deps.connectionGeneration,
      });
      if (!frame.success) return undefined;
      return deps.withPageOwner(workspace, (client) =>
        client.request(
          zcodeProtocolMethods.nativePluginPageSettings,
          frame.data,
          zcodeNativePluginPageSettingsResultSchema,
          deps.pageTimeout,
        ),
      );
    },
    async readPageResource(
      workspace: ZCodeNativePluginPageTarget["workspace"],
      rawRequest: ZCodeNativePluginPageRead | ZCodeNativePluginPageReadPreview,
    ): Promise<
      Extract<ZCodeNativePluginPageResult, { status: "resource" | "previewGone" }> | undefined
    > {
      const request =
        rawRequest &&
        typeof rawRequest === "object" &&
        "kind" in rawRequest &&
        rawRequest.kind === "readPreview"
          ? zcodeNativePluginPageReadPreviewSchema.safeParse(rawRequest)
          : zcodeNativePluginPageReadSchema.safeParse(rawRequest);
      if (!request.success) return undefined;
      const result = await deps.withPageOwner(workspace, (client) =>
        client.request(
          zcodeProtocolMethods.nativePluginPage,
          request.data,
          zcodeNativePluginPageResultSchema,
          deps.pageTimeout,
        ),
      );
      return result?.status === "resource" || result?.status === "previewGone" ? result : undefined;
    },
  };
}
