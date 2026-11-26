import type { ZCodeWorkspaceRef } from "@picode/shared";

export interface NativePluginAttachmentOutcomeLike {
  status: "attached" | "error";
  hostId?: string;
  code?: string;
}

export function workspaceKeyOf(
  workspace: Pick<ZCodeWorkspaceRef, "workspacePath" | "workspaceIdentity">,
): string {
  return workspace.workspaceIdentity?.trim() || workspace.workspacePath;
}

export function readWorkspaceRef(value: unknown): ZCodeWorkspaceRef | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { workspacePath, workspaceIdentity, remoteSessionId } = value as Record<string, unknown>;
  if (typeof workspacePath !== "string" || workspacePath.length === 0) return undefined;
  const ref: ZCodeWorkspaceRef = {
    workspacePath,
    workspaceKey: workspacePath,
    ...(typeof workspaceIdentity === "string" && workspaceIdentity.trim().length > 0
      ? { workspaceIdentity }
      : {}),
    ...(typeof remoteSessionId === "string" && remoteSessionId.length > 0
      ? { remoteSessionId }
      : {}),
  };
  return { ...ref, workspaceKey: workspaceKeyOf(ref) };
}
