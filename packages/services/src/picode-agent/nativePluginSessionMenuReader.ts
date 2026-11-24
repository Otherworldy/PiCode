import {
  zcodeNativePluginSessionMenuCheckSchema,
  zcodeNativePluginSessionMenuProofsSchema,
  zcodeProtocolMethods,
  type ZCodeNativePluginPageTarget,
  type ZCodeNativePluginSessionMenuProof,
  type ZCodeNativePluginSessionMenuSelector,
} from "@picode/shared";
import type { NativePluginAttachmentFacade } from "./nativePluginAttachment.js";
import { NATIVE_PLUGIN_PANEL_REQUEST_TIMEOUT_MS } from "./nativePluginPanel.js";
import type { ZCodeProtocolClient } from "./picodeProtocolClient.js";

type Workspace = ZCodeNativePluginPageTarget["workspace"];
export type NativePluginSessionMenuReader = (
  workspace: Workspace,
  selector?: ZCodeNativePluginSessionMenuSelector,
) => Promise<ZCodeNativePluginSessionMenuProof[]>;

export function createNativePluginSessionMenuReader(
  connection: Pick<NativePluginAttachmentFacade, "attachmentId" | "connectionGeneration">,
  withOwner: <T>(
    workspace: Workspace,
    request: (client: ZCodeProtocolClient) => Promise<T>,
  ) => Promise<T | undefined>,
  getFacade: () => Pick<NativePluginAttachmentFacade, "attachWorkspace">,
): NativePluginSessionMenuReader {
  return async (workspace, selector) => {
    const frame = zcodeNativePluginSessionMenuCheckSchema.safeParse({
      version: 1,
      workspace,
      ...(selector ? { selector } : {}),
      connectionAttachmentId: connection.attachmentId,
      connectionGeneration: connection.connectionGeneration,
    });
    if (!frame.success) return [];
    // 只按既有 owner 登记（底层的 client 解析是 existing-only）：不会为列举启动 agent 或 runner。
    const workspaceKey = workspace.workspaceIdentity?.trim() || workspace.workspacePath;
    const outcome = await getFacade().attachWorkspace({ ...workspace, workspaceKey });
    if (outcome.status !== "attached") return [];
    return (
      (await withOwner(workspace, (client) =>
        client.request(
          zcodeProtocolMethods.nativePluginSessionMenu,
          frame.data,
          zcodeNativePluginSessionMenuProofsSchema,
          { timeoutMs: NATIVE_PLUGIN_PANEL_REQUEST_TIMEOUT_MS },
        ),
      )) ?? []
    );
  };
}
