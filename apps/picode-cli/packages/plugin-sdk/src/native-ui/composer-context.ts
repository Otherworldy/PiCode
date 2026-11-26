import type { PluginUiNode } from "./wire.js";

/** 本地身份按整棵视图保留，即使其它控件也引用了同一动作 ID。 */
export function collectPluginUiComposerContextActions(view: PluginUiNode): {
  localActions: ReadonlyMap<string, string>;
  conflictingActionId: string | undefined;
} {
  const localActions = new Map<string, string>();
  const hostActions = new Set<string>();
  let conflictingActionId: string | undefined;

  function visit(node: PluginUiNode): void {
    if (node.type === "collapsible") {
      visit(node.header);
      visit(node.body);
    } else if (node.type === "list") {
      if (node.items) {
        for (const item of node.items) visit(item);
      }
      if (node.template) visit(node.template);
    } else if (node.type === "row" || node.type === "column") {
      if (node.type === "row") {
        visitRowAction(node, localActions, hostActions, (id) => {
          conflictingActionId ??= id;
        });
      }
      for (const child of node.children) visit(child);
    } else if (node.type === "button" && node.adds === "composer-context") {
      const text = node.text ?? "";
      const previousText = localActions.get(node.action);
      if (hostActions.has(node.action) || (previousText !== undefined && previousText !== text)) {
        conflictingActionId ??= node.action;
      }
      if (previousText === undefined) localActions.set(node.action, text);
    } else if (node.type === "button" || node.type === "form") {
      const actionId = node.type === "button" ? node.action : node.submitAction;
      if (localActions.has(actionId)) conflictingActionId ??= actionId;
      hostActions.add(actionId);
    }
  }

  visit(view);
  return { localActions, conflictingActionId };
}

function visitRowAction(
  node: Extract<PluginUiNode, { type: "row" }>,
  localActions: Map<string, string>,
  hostActions: Set<string>,
  onConflict: (actionId: string) => void,
): void {
  if (!node.action) return;
  if (localActions.has(node.action)) onConflict(node.action);
  hostActions.add(node.action);
}
