import type { NativePluginUiActionAvailability, NativePluginUiNode } from "../contract.js";
import type { NativePluginUiInteraction } from "./interactionState.js";

/** 视图树引用的全部动作 ID，用于诊断与宿主预检；渲染器不用它扩大授权。 */
export function collectViewActions(view: NativePluginUiNode): string[] {
  const actions: string[] = [];
  const visit = (node: NativePluginUiNode): void => {
    switch (node.type) {
      case "button":
        actions.push(node.action);
        return;
      case "form":
        actions.push(node.submitAction);
        return;
      case "row":
        if (node.action) actions.push(node.action);
        for (const child of node.children) visit(child);
        return;
      case "column":
        for (const child of node.children) visit(child);
        return;
      case "collapsible":
        visit(node.header);
        visit(node.body);
        return;
      case "list":
        for (const item of node.items ?? []) visit(item);
        if (node.template) visit(node.template);
        return;
      default:
        return;
    }
  };
  visit(view);
  return [...new Set(actions)];
}

/**
 * 可触发判定：授权集合来自宿主签发的快照，单飞门禁属于渲染器。
 * 两种不可用原因都要保留可见文案，只禁用触发。
 */
export function resolveActionAvailability(input: {
  actionId: string;
  allowedActions: readonly string[];
  interaction: NativePluginUiInteraction;
}): NativePluginUiActionAvailability {
  if (input.interaction.phase === "pending") {
    return { available: false, reason: "pending" };
  }
  if (!input.allowedActions.includes(input.actionId)) {
    return { available: false, reason: "not-authorized" };
  }
  return { available: true };
}
