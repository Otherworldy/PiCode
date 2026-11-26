import { describe, expect, it } from "vitest";
import {
  NATIVE_PLUGIN_UI_NODE_TYPES,
  type NativePluginUiInvocation,
  type NativePluginUiNode,
} from "./contract.js";
import { exampleNativePluginInvocation, exampleNativePluginView } from "./contract.example.js";
import { collectViewActions } from "./domain/actionPolicy.js";
import { readInitialFormDraft, normalizeFormValues } from "./domain/formValues.js";

/**
 * 目录形状必须与 `@picode/plugin-sdk` native-ui v1 一致：
 * 新增或改名节点类型属于宿主发布变更，必须在这里显式改一次。
 */
describe("native plugin ui contract", () => {
  it("获批组件集与已发布目录一致", () => {
    expect([...NATIVE_PLUGIN_UI_NODE_TYPES]).toEqual([
      "text",
      "status",
      "badge",
      "icon",
      "row",
      "column",
      "list",
      "table",
      "log",
      "form",
      "button",
    ]);
  });

  it("示例视图覆盖全部获批组件，并只引用自己的动作", () => {
    const view: NativePluginUiNode = exampleNativePluginView;
    expect(collectViewActions(view).sort()).toEqual(["refresh", "save"]);
    const form = view.type === "list" ? view.items?.find((item) => item.type === "form") : undefined;
    if (!form || form.type !== "form") throw new Error("示例视图缺少表单节点");
    const values = normalizeFormValues(form.fields, readInitialFormDraft(form.fields));
    expect(values).toEqual({ enabled: false, name: "" });
  });

  it("示例调用只携带声明字段", () => {
    const invocation: NativePluginUiInvocation = exampleNativePluginInvocation;
    expect(invocation.actionId).toBe("save");
    expect(Object.keys(invocation.input ?? {}).sort()).toEqual(["count", "enabled", "name"]);
  });
});
