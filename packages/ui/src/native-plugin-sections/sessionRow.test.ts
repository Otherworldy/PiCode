import { describe, expect, it } from "vitest";
import { findSessionRowItemKey } from "./sessionRow.js";

type Item = {
  workspacePath: string;
  workspaceIdentity?: string;
  taskId: string;
  occurrence: string;
};

function find(items: Item[], activeTaskId: string | null, activeWorkspaceKey = "D:/work/a") {
  return findSessionRowItemKey({
    items,
    activeWorkspaceKey,
    activeTaskId,
    itemKey: (item) => item.occurrence,
  });
}

/**
 * 选中会话行只挂一份 `session.row`：重复出现时取第一个 active 行；
 * 未选中、workspaceKey 不匹配（同路径不同身份）都不挂载。
 */
describe("session row single mount owner", () => {
  it("returns the first active occurrence when the same session is repeated", () => {
    expect(
      find(
        [
          { workspacePath: "D:/work/a", taskId: "task-1", occurrence: "first" },
          { workspacePath: "D:/work/a", taskId: "task-1", occurrence: "second" },
        ],
        "task-1",
      ),
    ).toBe("first");
  });

  it("returns nothing when no task is selected", () => {
    expect(
      find([{ workspacePath: "D:/work/a", taskId: "task-1", occurrence: "row" }], null),
    ).toBeNull();
  });

  it("returns nothing when the selected task belongs to another workspace identity", () => {
    expect(
      find(
        [
          {
            workspacePath: "D:/work/a",
            workspaceIdentity: "other",
            taskId: "task-1",
            occurrence: "row",
          },
        ],
        "task-1",
      ),
    ).toBeNull();
  });

  it("matches by workspace identity key when the row carries one", () => {
    expect(
      find(
        [
          {
            workspacePath: "D:/work/a",
            workspaceIdentity: "local-key",
            taskId: "task-1",
            occurrence: "row",
          },
        ],
        "task-1",
        "local-key",
      ),
    ).toBe("row");
  });
});
