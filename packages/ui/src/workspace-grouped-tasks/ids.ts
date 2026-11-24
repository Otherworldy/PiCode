import type { ZCodeTaskMeta } from "@picode/shared";
import { buildTaskWorkspaceKey } from "@/lib/taskQueryCache.js";

function taskKey(
  task: Pick<ZCodeTaskMeta, "workspacePath" | "workspaceIdentity" | "taskId">,
): string {
  return `${buildTaskWorkspaceKey(task.workspacePath, task.workspaceIdentity)}\u0000${task.taskId}`;
}

/**
 * 行是否正是当前选中会话：workspace key + taskId 同时匹配。
 * 行高亮和 `session.row` 挂载必须用同一条判定，否则会出现区块挂在未被选中的行上。
 */
function isGroupedTaskActive(input: {
  task: Pick<ZCodeTaskMeta, "workspacePath" | "workspaceIdentity" | "taskId">;
  activeWorkspacePath: string;
  activeWorkspaceIdentity?: string | undefined;
  activeTaskId: string | null;
}): boolean {
  if (!input.activeTaskId || input.activeTaskId !== input.task.taskId) {
    return false;
  }
  return (
    buildTaskWorkspaceKey(input.activeWorkspacePath, input.activeWorkspaceIdentity) ===
    buildTaskWorkspaceKey(input.task.workspacePath, input.task.workspaceIdentity)
  );
}

export { isGroupedTaskActive, taskKey };
