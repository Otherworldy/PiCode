import type { PromptAttachmentStageParams, PromptAttachmentStageResult } from "@picode/services";
import { parseRemoteWorkspaceIdentity } from "@picode/shared";
import { sshChatPreparedSchema } from "@picode/shared/picode-protocol-v4";

type Target = Pick<PromptAttachmentStageParams, "workspaceIdentity" | "remoteSessionId"> & {
  sessionId?: string | null;
};
export function isSshChatTarget(target: Target) {
  return parseRemoteWorkspaceIdentity(target.workspaceIdentity ?? "")?.kind === "ssh";
}
export const sshChatOwnerKey = (t: Target | undefined) =>
  t?.remoteSessionId && t.workspaceIdentity && t.sessionId
    ? JSON.stringify([t.workspaceIdentity, t.remoteSessionId, t.sessionId])
    : undefined;

export function acceptsRemoteAttachment(
  receipt: PromptAttachmentStageResult,
  target: Target & { operationId: string },
): boolean {
  // SSH 只信会话签发的内容引用；WSL/Docker 的远端 Agent 则必须拿到真实远端路径。
  if (!isSshChatTarget(target)) return receipt.kind === undefined && receipt.staged === true;
  const parsed = sshChatPreparedSchema.safeParse(receipt);
  return (
    parsed.success &&
    parsed.data.operationId === target.operationId &&
    sshChatOwnerKey(parsed.data) === sshChatOwnerKey(target)
  );
}
