/**
 * 登记校验来源：只接受宿主实际登记过的工作区（`AppSettings.lastWorkspaceSession`）。
 * 插件或未授权调用方不能凭任意路径登记成员；命中后用登记记录里的路径与身份规范化，
 * 忽略调用方自行拼接的写法。
 */
import {
  resolveRemoteWorkspaceSessionIdentity,
  resolveWorkspaceKey,
  type PersistedWorkspaceSessionEntry,
} from "@picode/shared";
import type {
  ProjectCatalogWorkspaceReference,
  ProjectCatalogWorkspaceResolver,
} from "../app/ports.js";
import type { ProjectCatalogSettingsReader } from "./restoredWorkspaceBootstrapSource.js";

function isProjectWorkspace(entry: PersistedWorkspaceSessionEntry): boolean {
  return !(entry.kind === "local" && entry.workspacePurpose === "conversation");
}

export function createRestoredWorkspaceRegistrationResolver(
  settings: ProjectCatalogSettingsReader,
): ProjectCatalogWorkspaceResolver {
  return {
    async resolve(reference: ProjectCatalogWorkspaceReference) {
      if (!reference.workspacePath.trim()) return null;
      const snapshot = await settings.get();
      const workspaceKey = resolveWorkspaceKey(reference);
      const entry = (snapshot.lastWorkspaceSession ?? []).find(
        (candidate) =>
          candidate.kind === reference.kind &&
          isProjectWorkspace(candidate) &&
          (candidate.kind === "remote"
            ? resolveRemoteWorkspaceSessionIdentity(candidate)
            : resolveWorkspaceKey(candidate)) === workspaceKey,
      );
      if (!entry) return null;
      return {
        kind: entry.kind,
        workspacePath: entry.workspacePath,
        ...(entry.kind === "remote"
          ? { workspaceIdentity: resolveRemoteWorkspaceSessionIdentity(entry) }
          : {}),
      };
    },
  };
}
