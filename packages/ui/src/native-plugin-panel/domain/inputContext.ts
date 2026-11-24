import { collectPluginUiComposerContextActions } from "@picode/plugin-sdk";
import type { NativePluginUiInvokeHandler, NativePluginUiNode } from "@/native-plugin-ui/index.js";

export interface NativePluginComposerContextRequest {
  actionId: string;
  contributionId: string;
  pluginId: string;
  text: string;
}

export type NativePluginComposerContextHandler = (
  request: NativePluginComposerContextRequest,
) => boolean;

export type DeliverComposerContext = (
  request: NativePluginComposerContextRequest,
) => boolean | Promise<boolean>;

export function withNativePluginComposerContextActions({
  view,
  plugin,
  allowedActions,
  onInvoke,
  add,
}: {
  view: NativePluginUiNode;
  plugin: Pick<NativePluginComposerContextRequest, "pluginId" | "contributionId">;
  allowedActions: readonly string[];
  onInvoke: NativePluginUiInvokeHandler;
  add?: DeliverComposerContext;
}): { allowedActions: readonly string[]; invoke: NativePluginUiInvokeHandler } {
  const { conflictingActionId, localActions } = collectPluginUiComposerContextActions(view);
  if (localActions.size === 0) return { allowedActions, invoke: onInvoke };
  const runnerActions = allowedActions.filter((id) => !localActions.has(id));
  const deliverLocal = conflictingActionId === undefined ? add : undefined;
  return {
    allowedActions: deliverLocal ? [...runnerActions, ...localActions.keys()] : runnerActions,
    invoke: async (invocation) => {
      const text = localActions.get(invocation.actionId);
      if (text === undefined) return onInvoke(invocation);
      if (
        text &&
        invocation.input === undefined &&
        (await deliverLocal?.({ ...plugin, actionId: invocation.actionId, text }))
      ) {
        return { status: "ok" };
      }
      return { status: "rejected", code: "native_composer_context_unavailable" };
    },
  };
}
