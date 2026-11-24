import { buildTaskWorkspaceKey } from "@/lib/taskQueryCache.js";

type SessionRowTask = {
  workspacePath: string;
  workspaceIdentity?: string | undefined;
  taskId: string;
};

/**
 * 选中会话行的唯一挂载点。
 *
 * 同一会话可能重复出现在置顶区、时间线和 purpose 分组里。三个列表各自调用这里，
 * 只返回第一个 active 行的 key，调用方据此渲染唯一一份 `session.row` 区块。
 * 置顶查询与 timeline / 项目列表互斥（`pinned = 1` 与 `pinned = 0`），所以跨表面
 * 也只有一个列表能命中。
 */
export function findSessionRowItemKey<T extends SessionRowTask>(input: {
  items: readonly T[];
  activeWorkspaceKey: string;
  activeTaskId: string | null;
  itemKey: (item: T) => string;
}): string | null {
  if (!input.activeTaskId) return null;
  const activeItem = input.items.find(
    (candidate) =>
      candidate.taskId === input.activeTaskId &&
      buildTaskWorkspaceKey(candidate.workspacePath, candidate.workspaceIdentity) ===
        input.activeWorkspaceKey,
  );
  return activeItem ? input.itemKey(activeItem) : null;
}
