import {
  isRemoteWorkspaceIdentity,
  pluginHostPreferencesPatchSchema,
  pluginHostPreferencesRequestSchema,
  pluginHostPreferencesResponseSchema,
  type ZCodeProtocolRequestId,
} from "@picode/shared";
import type { z } from "zod";
import type { PluginHostPreferencesSnapshotReader, PluginHostPreferencesWriter } from "#src/setting/pluginHostPreferences.js";
import type { ZCodeProtocolClient } from "./picodeProtocolClient.js";

/**
 * 私有 stdio `nativePlugin/requestHostPreferences` 的 Host 侧应答（OpenSpec 4.2）。
 *
 * 只有本窗口 Host 自己持有的设置事实才能回答：受信私有 stdio 之外的连接、没有注入
 * 读取端口的 Host（独立 CLI、standalone server、desktop-attached-remote）与远端
 * workspace 一律回答不可用，不允许用本进程设置冒充桌面窗口 Host。
 *
 * 失败只记分类原因并回答同一种「不可用」：不回传校验细节、异常文本或偏好值，
 * 也不发第二个响应。该帧不注册为 RPC，渲染器拿不到这个入口。
 */

type NativePluginHostPreferencesResponse = z.infer<typeof pluginHostPreferencesResponseSchema>;

const UNAVAILABLE_RESPONSE: NativePluginHostPreferencesResponse = { status: "unavailable" };

interface NativePluginHostPreferencesWorkspace {
  workspaceIdentity?: string;
  /** 远程运行时身份：remote/SSH Agent 不是桌面窗口 Host 的偏好读方。 */
  remoteSessionId?: string;
}

export async function respondToNativePluginHostPreferencesWrite(input: {
  client: Pick<ZCodeProtocolClient, "respond" | "transportKind">;
  requestId: ZCodeProtocolRequestId;
  params: unknown;
  workspace: NativePluginHostPreferencesWorkspace;
  write?: PluginHostPreferencesWriter;
}): Promise<void> {
  const { client, requestId, workspace, write } = input;
  let status: "saved" | "unavailable" = "unavailable";
  if (client.transportKind === "stdio" && write && !workspace.remoteSessionId &&
    !isRemoteWorkspaceIdentity(workspace.workspaceIdentity ?? "")) {
    const patch = pluginHostPreferencesPatchSchema.safeParse(input.params);
    if (patch.success) {
      try { await write(patch.data); status = "saved"; } catch { /* 已提交状态由设置 owner 确认。 */ }
    }
  }
  await client.respond(requestId, { status }).catch(() => {});
}

export type NativePluginHostPreferencesFailureReason =
  | "invalid-params"
  | "untrusted-client"
  | "read-failed"
  | "respond-failed";

interface NativePluginHostPreferencesFailure {
  readonly reason: NativePluginHostPreferencesFailureReason;
  readonly error?: unknown;
}

export async function respondToNativePluginHostPreferencesRequest(input: {
  client: Pick<ZCodeProtocolClient, "respond" | "transportKind">;
  requestId: ZCodeProtocolRequestId;
  params: unknown;
  workspace: NativePluginHostPreferencesWorkspace;
  /** 缺省即本 Host 不持有窗口设置事实，一律不可用。 */
  read?: PluginHostPreferencesSnapshotReader;
  onFailure?(failure: NativePluginHostPreferencesFailure): void;
}): Promise<void> {
  const { client, onFailure, requestId } = input;

  // 响应不可追回：发送失败只记原因，绝不再补第二个响应（也不会升级成 error response）。
  const respond = async (response: NativePluginHostPreferencesResponse): Promise<void> => {
    try {
      await client.respond(requestId, response);
    } catch (error) {
      onFailure?.({ error, reason: "respond-failed" });
    }
  };

  // 严格空对象：形状不对就不读设置，也不回显是哪个字段不合法。
  if (!pluginHostPreferencesRequestSchema.safeParse(input.params).success) {
    onFailure?.({ reason: "invalid-params" });
    await respond(UNAVAILABLE_RESPONSE);
    return;
  }

  if (
    client.transportKind !== "stdio" ||
    !input.read ||
    // 空串按无远端会话处理，与其它远端判定一致；非空就是不属本窗口 Host 的读方。
    Boolean(input.workspace.remoteSessionId) ||
    isRemoteWorkspaceIdentity(input.workspace.workspaceIdentity ?? "")
  ) {
    onFailure?.({ reason: "untrusted-client" });
    await respond(UNAVAILABLE_RESPONSE);
    return;
  }

  let response = UNAVAILABLE_RESPONSE;
  try {
    const snapshot = await input.read();
    if (snapshot) {
      response = pluginHostPreferencesResponseSchema.parse({ snapshot, status: "available" });
    }
  } catch (error) {
    onFailure?.({ error, reason: "read-failed" });
  }
  await respond(response);
}
