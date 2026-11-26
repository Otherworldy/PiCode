import type { NativePluginUiInvocation, NativePluginUiNode } from "./contract.js";

/** 覆盖全部获批组件的最小示例视图；也用于测试渲染器对每种节点的处理。 */
export const exampleNativePluginView: NativePluginUiNode = {
  type: "list",
  items: [
    { type: "icon", name: "terminal", tone: "subtle" },
    { type: "text", text: "Build finished" },
    { type: "status", label: "healthy", tone: "info" },
    {
      type: "table",
      columns: ["step", "duration"],
      rows: [["install", "12s"]],
    },
    { type: "log", lines: ["line 1"] },
    {
      type: "form",
      fields: [
        { id: "name", title: "Name" },
        { id: "count", title: "Count", type: "number" },
        { id: "enabled", title: "Enabled", type: "boolean" },
      ],
      submitAction: "save",
    },
    { type: "button", title: "Refresh", action: "refresh" },
  ],
};

export const exampleNativePluginInvocation: NativePluginUiInvocation = {
  actionId: "save",
  input: { count: 2, enabled: true, name: "sample" },
};
