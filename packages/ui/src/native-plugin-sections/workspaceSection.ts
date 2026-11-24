import { isRemoteWorkspaceIdentity } from "@picode/shared";

/** 工作区区块的目标工作区：口径与原生页面协议的 `workspace` 字段一致。 */
type WorkspaceSectionTarget = {
  workspacePath: string;
  workspaceIdentity?: string;
};

/**
 * 工作区区块的挂载目标。
 *
 * 只有本窗口的本地、非临时工作区才挂载原生区块：远程工作区由各自附件承载，
 * 临时外部目录没有本窗口的宿主投影（见 docs/specs/picode-native-plugin-workspace-surfaces.md）。
 * 判定与既有 Git 面板挂载保持一致，避免同一协议在四个表面出现两套可用性规则。
 */
export function resolveWorkspaceSectionTarget(input: {
  workspacePath: string | null | undefined;
  workspaceIdentity?: string | null | undefined;
  workspaceRemoteSessionId?: string | null | undefined;
}): WorkspaceSectionTarget | null {
  const workspacePath = input.workspacePath?.trim();
  if (!workspacePath) return null;
  if (input.workspaceRemoteSessionId?.trim()) return null;
  const workspaceIdentity = input.workspaceIdentity?.trim();
  if (workspaceIdentity && isRemoteWorkspaceIdentity(workspaceIdentity)) return null;
  return { workspacePath, ...(workspaceIdentity ? { workspaceIdentity } : {}) };
}