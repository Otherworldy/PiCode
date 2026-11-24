/**
 * 首次初始化：既有工作区恢复记录 → 项目目录成员。
 * 只做纯映射，恢复记录是初始化来源而不是持续回写来源。
 */
import type { ProjectCatalogMember, ProjectCatalogMemberKind } from "../contract.js";
import { createCatalogMember } from "./catalog.js";

export interface ProjectCatalogRestoredWorkspace {
  readonly kind: ProjectCatalogMemberKind;
  readonly workspacePath: string;
  readonly workspaceIdentity?: string;
  /** 恢复记录里的用户自定义显示名，首次初始化时作为共享别名。 */
  readonly displayName?: string;
  /** 旧本地的项目分类；conversation 是聊天载体，不是项目。 */
  readonly workspacePurpose?: "project" | "conversation";
}

export function mapRestoredWorkspacesToMembers(
  entries: readonly ProjectCatalogRestoredWorkspace[],
  createId: () => string,
): ProjectCatalogMember[] {
  const members: ProjectCatalogMember[] = [];
  const seenWorkspaceKeys = new Set<string>();
  for (const entry of entries) {
    if (entry.kind === "local" && entry.workspacePurpose === "conversation") continue;
    if (typeof entry.workspacePath !== "string" || !entry.workspacePath.trim()) continue;
    const member = createCatalogMember(
      {
        kind: entry.kind,
        workspacePath: entry.workspacePath,
        ...(entry.workspaceIdentity ? { workspaceIdentity: entry.workspaceIdentity } : {}),
        ...(entry.displayName ? { alias: entry.displayName } : {}),
      },
      createId,
    );
    if (seenWorkspaceKeys.has(member.workspaceKey)) continue;
    seenWorkspaceKeys.add(member.workspaceKey);
    members.push(member);
  }
  return members;
}
