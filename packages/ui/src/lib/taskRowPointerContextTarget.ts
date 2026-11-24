/**
 * 列表级右键菜单在触屏长按时拿不到行目标：Radix `ContextMenuTrigger` 用 `pointerdown` 的
 * 700ms 定时器直接 `onOpenChange(true)`，不派发 `contextmenu`，行的 `onContextMenu` 不会执行。
 *
 * 这里在按下时只读出行 DOM 契约里的 key，不打开菜单、不挂载菜单内容、不发请求，
 * 留给 Radix 真正打开菜单时取用一次。
 */

export const TASK_ROW_ITEM_KEY_ATTRIBUTE = "data-task-item-key";
export const TASK_ROW_TASK_ID_ATTRIBUTE = "data-task-id";

export interface TaskRowPointerContextTarget {
  /** 与置顶/时间线的 `itemKey`、`buildTaskWorkspaceKey` 同口径的复合行 key。 */
  itemKey: string;
  taskId: string;
}

interface TaskRowAttributeHost {
  getAttribute?: (name: string) => string | null;
}

interface TaskRowLookupTarget {
  closest?: (selector: string) => TaskRowAttributeHost | null;
}

function readNonEmptyAttribute(row: TaskRowAttributeHost | null, name: string): string {
  return row?.getAttribute?.(name)?.trim() ?? "";
}

export function readTaskRowPointerContextTarget(
  pointerType: string | undefined,
  target: unknown,
): TaskRowPointerContextTarget | null {
  // 鼠标右键与来源不明的指针继续走行 onContextMenu，这里不参与。
  if (pointerType !== "touch" && pointerType !== "pen") {
    return null;
  }

  const closest = (target as TaskRowLookupTarget | null | undefined)?.closest;
  if (typeof closest !== "function") {
    return null;
  }

  const row = closest.call(target, `[${TASK_ROW_ITEM_KEY_ATTRIBUTE}]`);
  const itemKey = readNonEmptyAttribute(row, TASK_ROW_ITEM_KEY_ATTRIBUTE);
  const taskId = readNonEmptyAttribute(row, TASK_ROW_TASK_ID_ATTRIBUTE);
  // 行属性不完整时 fail closed：宁可菜单没有内容，也不把落点猜成别的行。
  return itemKey && taskId ? { itemKey, taskId } : null;
}
