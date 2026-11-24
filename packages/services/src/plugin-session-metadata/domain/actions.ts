/**
 * 会话元数据动作目录与纯投影（domain 层）。
 *
 * 这里只有纯函数：动作 → 描述符、动作 + 目标 → owner 作用域、领域 meta → 有界投影。
 * 任何授权状态、IO 或领域写入都不在这一层。
 */
import { resolveWorkspaceKey } from "@picode/shared";
import type { ZCodeTaskMeta } from "@picode/shared";
import type {
  PluginTaskMetadataAction,
  PluginTaskMetadataActionDescriptor,
  PluginTaskMetadataScope,
  PluginTaskMetadataSession,
  PluginTaskMetadataTarget,
} from "../contract.js";
import { PluginTaskMetadataError } from "../contract.js";

const ACTION_DESCRIPTORS: readonly PluginTaskMetadataActionDescriptor[] = [
  { access: "read", action: "session.list", gesture: false, retryable: true, scope: "workspace" },
  {
    access: "write",
    action: "session.create",
    gesture: true,
    retryable: false,
    scope: "workspace",
  },
  { access: "write", action: "session.rename", gesture: true, retryable: false, scope: "session" },
  { access: "write", action: "session.pin", gesture: true, retryable: false, scope: "session" },
  { access: "write", action: "session.unread", gesture: true, retryable: false, scope: "session" },
  { access: "write", action: "session.group", gesture: true, retryable: false, scope: "session" },
  { access: "write", action: "session.archive", gesture: true, retryable: false, scope: "session" },
  {
    access: "write",
    action: "session.deleteArchived",
    gesture: true,
    // 归档 guard + tombstone：重复提交不会删历史，这是唯一允许重连重发的写动作。
    retryable: true,
    scope: "session",
  },
];

/** 未知 ID 返回 undefined：装配层据此拒绝，不落进任何领域调用。 */
export function getPluginTaskMetadataAction(
  action: string,
): PluginTaskMetadataActionDescriptor | undefined {
  return ACTION_DESCRIPTORS.find((descriptor) => descriptor.action === action);
}

export function listPluginTaskMetadataActions(): PluginTaskMetadataActionDescriptor[] {
  return ACTION_DESCRIPTORS.map((descriptor) => ({ ...descriptor }));
}

export function isPluginTaskMetadataAction(value: string): value is PluginTaskMetadataAction {
  return ACTION_DESCRIPTORS.some((descriptor) => descriptor.action === value);
}

export function pluginTaskMetadataWorkspaceKey(target: PluginTaskMetadataTarget): string {
  return resolveWorkspaceKey(target);
}

/** 作用域只由动作与目标推导：插件不能靠载荷把请求扩到别的会话。 */
export function resolvePluginTaskMetadataScope(
  target: PluginTaskMetadataTarget,
  descriptor: PluginTaskMetadataActionDescriptor,
): PluginTaskMetadataScope {
  const workspacePath = target.workspacePath?.trim();
  if (!workspacePath) {
    throw new PluginTaskMetadataError("invalid-target", "Task metadata target needs a workspace");
  }
  const workspaceKey = pluginTaskMetadataWorkspaceKey({
    workspacePath,
    ...(target.workspaceIdentity ? { workspaceIdentity: target.workspaceIdentity } : {}),
  });
  if (descriptor.scope === "workspace") {
    if (target.sessionId) {
      throw new PluginTaskMetadataError(
        "invalid-target",
        `${descriptor.action} does not target a single session`,
      );
    }
    return { kind: "workspace", workspaceKey };
  }
  const sessionId = target.sessionId?.trim();
  if (!sessionId) {
    throw new PluginTaskMetadataError(
      "invalid-target",
      `${descriptor.action} needs the session the user acted on`,
    );
  }
  return { kind: "session", sessionId, workspaceKey };
}

export function toPluginTaskMetadataSession(meta: ZCodeTaskMeta): PluginTaskMetadataSession {
  const titleRevision = meta.titleRevision;
  const unreadAt = meta.unreadAt;
  return {
    createdAt: meta.createdAt,
    sessionId: meta.taskId,
    title: meta.title,
    ...(titleRevision === undefined ? {} : { titleRevision }),
    updatedAt: meta.updatedAt,
    ...(unreadAt === undefined ? {} : { unreadAt }),
  };
}
