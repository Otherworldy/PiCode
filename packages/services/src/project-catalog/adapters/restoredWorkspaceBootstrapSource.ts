/**
 * 首次初始化来源适配器：只读既有工作区恢复记录（`AppSettings.lastWorkspaceSession`）。
 * 不读 `recentProjects`（那是 MRU，不是项目目录），也不在之后回写设置。
 */
import {
  resolveRemoteWorkspaceSessionIdentity,
  type PersistedWorkspaceSessionEntry,
} from "@picode/shared";
import type { ProjectCatalogBootstrapSource } from "../app/ports.js";
import type { ProjectCatalogRestoredWorkspace } from "../domain/bootstrap.js";

export interface ProjectCatalogRestoredWorkspaceSettings {
  readonly lastWorkspaceSession?: readonly PersistedWorkspaceSessionEntry[];
}

export interface ProjectCatalogSettingsReader {
  get(): Promise<ProjectCatalogRestoredWorkspaceSettings>;
}

function toRestoredWorkspace(
  entry: PersistedWorkspaceSessionEntry,
): ProjectCatalogRestoredWorkspace {
  if (entry.kind === "local") {
    return {
      kind: "local",
      workspacePath: entry.workspacePath,
      workspacePurpose: entry.workspacePurpose ?? "project",
      ...(entry.displayName ? { displayName: entry.displayName } : {}),
    };
  }
  return {
    kind: "remote",
    workspacePath: entry.workspacePath,
    workspaceIdentity: resolveRemoteWorkspaceSessionIdentity(entry),
    ...(entry.displayName ? { displayName: entry.displayName } : {}),
  };
}

export function createRestoredWorkspaceBootstrapSource(
  settings: ProjectCatalogSettingsReader,
): ProjectCatalogBootstrapSource {
  return {
    async readRestoredWorkspaces() {
      const snapshot = await settings.get();
      return (snapshot.lastWorkspaceSession ?? []).map(toRestoredWorkspace);
    },
  };
}
