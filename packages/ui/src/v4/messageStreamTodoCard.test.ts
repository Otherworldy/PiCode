import { describe, expect, it } from "vitest";
import { buildComposerTodo } from "./messageStreamTodoModel.js";

const widgets = [
  {
    key: "plannotator-progress",
    lines: ["☑ 画背景", "☐ 画自行车", "noise", "☐ 画鹈鹕"],
  },
];

describe("buildComposerTodo", () => {
  it("always returns null now that plugin todos use native plugin slots instead of plannotator progress widgets", () => {
    expect(buildComposerTodo(false, widgets)).toBeNull();
    expect(buildComposerTodo(true, widgets)).toBeNull();
    expect(buildComposerTodo(true, [])).toBeNull();
  });
});
