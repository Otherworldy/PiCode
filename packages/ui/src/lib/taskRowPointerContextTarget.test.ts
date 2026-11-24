import { describe, expect, it } from "vitest";
import {
  readTaskRowPointerContextTarget,
  TASK_ROW_ITEM_KEY_ATTRIBUTE,
  TASK_ROW_TASK_ID_ATTRIBUTE,
} from "./taskRowPointerContextTarget.js";

/**
 * 触屏长按只记录按下命中的行：这里用最小结构替身锁定读取口径，
 * 不需要真实 DOM，也不引入任何服务或 store。
 */
interface FakeRow {
  closest: (selector: string) => FakeRow | null;
  getAttribute: (name: string) => string | null;
}

function createRow(attributes: Record<string, string | null>): FakeRow {
  const row: FakeRow = {
    closest: (selector) => (selector === `[${TASK_ROW_ITEM_KEY_ATTRIBUTE}]` ? row : null),
    getAttribute: (name) => attributes[name] ?? null,
  };
  return row;
}

function createChildOf(row: FakeRow | null) {
  return { closest: () => row };
}

describe("触屏长按的菜单目标落点", () => {
  it("触屏/手写笔命中行时返回行的 itemKey 与 taskId", () => {
    const row = createRow({
      [TASK_ROW_ITEM_KEY_ATTRIBUTE]: "/workspace:task-1",
      [TASK_ROW_TASK_ID_ATTRIBUTE]: "task-1",
    });
    for (const pointerType of ["touch", "pen"]) {
      expect(readTaskRowPointerContextTarget(pointerType, createChildOf(row))).toEqual({
        itemKey: "/workspace:task-1",
        taskId: "task-1",
      });
    }
  });

  it("鼠标指针不记录落点，桌面右键仍由行 onContextMenu 上报", () => {
    const row = createRow({
      [TASK_ROW_ITEM_KEY_ATTRIBUTE]: "/workspace:task-1",
      [TASK_ROW_TASK_ID_ATTRIBUTE]: "task-1",
    });
    expect(readTaskRowPointerContextTarget("mouse", createChildOf(row))).toBeNull();
    expect(readTaskRowPointerContextTarget(undefined, createChildOf(row))).toBeNull();
  });

  it("按下空白处不产生目标", () => {
    expect(readTaskRowPointerContextTarget("touch", createChildOf(null))).toBeNull();
  });

  it("非元素目标或没有 closest 的目标不算命中行", () => {
    expect(readTaskRowPointerContextTarget("touch", null)).toBeNull();
    expect(readTaskRowPointerContextTarget("touch", {})).toBeNull();
    expect(readTaskRowPointerContextTarget("touch", "/workspace:task-1")).toBeNull();
  });

  it("行属性缺失或空白时fail closed，不给半个目标", () => {
    expect(
      readTaskRowPointerContextTarget(
        "touch",
        createChildOf(createRow({ [TASK_ROW_ITEM_KEY_ATTRIBUTE]: "/workspace:task-1" })),
      ),
    ).toBeNull();
    expect(
      readTaskRowPointerContextTarget(
        "touch",
        createChildOf(createRow({ [TASK_ROW_TASK_ID_ATTRIBUTE]: "task-1" })),
      ),
    ).toBeNull();
    expect(
      readTaskRowPointerContextTarget(
        "touch",
        createChildOf(
          createRow({
            [TASK_ROW_ITEM_KEY_ATTRIBUTE]: "   ",
            [TASK_ROW_TASK_ID_ATTRIBUTE]: "task-1",
          }),
        ),
      ),
    ).toBeNull();
  });
});
