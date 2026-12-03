import type { PluginUiScalar } from "@picode/plugin-sdk";
import { useCallback, useMemo, useReducer, useRef } from "react";
import { cn } from "@/components/lib/utils.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import type {
  NativePluginUiInvokeHandler,
  NativePluginUiInvokeResult,
  NativePluginUiNode,
} from "../contract.js";
import { resolveActionAvailability } from "../domain/actionPolicy.js";
import { INITIAL_INTERACTION, reduceInteraction } from "../domain/interactionState.js";
import { NativePluginUiInteractionStatus } from "./NativePluginUiInteractionStatus.js";
import { NativePluginUiNodeView } from "./NativePluginUiNodeView.js";
import type { NativePluginUiGesture, NativePluginUiRuntime } from "./nativePluginUiRuntime.js";

export interface NativePluginUiViewProps {
  /** 宿主为本快照签发的可触发动作集；渲染器不会据此之外的动作发起调用。 */
  allowedActions: readonly string[];
  /** Optional host-owned storage key for a root collapsible. */
  collapsibleStorageKey?: string;
  /** 取消表单的宿主回调（仅表单声明 cancelTitle 时显示按钮）。 */
  onCancel?: () => void;
  /** 显式类型化调用回调；只在真实用户手势后调用一次。 */
  onInvoke: NativePluginUiInvokeHandler;
  /** 打开目标 Surface 的宿主回调（如按钮声明 openSurface）。 */
  onOpenSurface?: (surfaceId: string, params?: Record<string, PluginUiScalar>) => void;
  /** 插件展示名，仅用于无障碍标注来源。 */
  pluginLabel?: string;
  /** 插件发布的当前状态对象（供 `$bind` 表达式绑定）。 */
  state?: Record<string, unknown>;
  /** 插件推送的流式日志缓冲（key 为 `streamId`）。 */
  streams?: Readonly<Record<string, string>>;
  /** 宿主已按 SDK 校验的声明树。 */
  view: NativePluginUiNode;
}

function hasPanelLogDescendant(node: NativePluginUiNode): boolean {
  if (node.type === "log") return node.presentation === "panel";
  if (node.type === "collapsible") {
    return hasPanelLogDescendant(node.header) || hasPanelLogDescendant(node.body);
  }
  if (node.type === "row" || node.type === "column") return node.children.some(hasPanelLogDescendant);
  return false;
}

/**
 * 插件声明的宿主组件视图。支持动态 `$bind` 状态绑定与有界日志流。
 */
export function NativePluginUiView({
  allowedActions,
  collapsibleStorageKey,
  onCancel,
  onInvoke,
  onOpenSurface,
  pluginLabel,
  state,
  streams,
  view,
}: NativePluginUiViewProps) {
  const { intl } = useZCodeIntl();
  const [interaction, dispatch] = useReducer(reduceInteraction, INITIAL_INTERACTION);
  const pendingLockRef = useRef<string | null>(null);
  const fillHeight = useMemo(() => hasPanelLogDescendant(view), [view]);

  const invoke = useCallback(
    (actionId: string, gesture: NativePluginUiGesture) => {
      if (pendingLockRef.current !== null) return;
      if (!allowedActions.includes(actionId)) return;
      if (!gesture.trusted) return;
      pendingLockRef.current = actionId;
      dispatch({ actionId, type: "begin" });
      void (async () => {
        let result: NativePluginUiInvokeResult;
        try {
          result = await onInvoke({
            actionId,
            ...(gesture.input === undefined ? {} : { input: gesture.input }),
          });
        } catch {
          result = { status: "error" };
        }
        pendingLockRef.current = null;
        dispatch({ actionId, result, type: "settle" });
      })();
    },
    [allowedActions, onInvoke],
  );

  const runtime = useMemo<NativePluginUiRuntime>(
    () => ({
      invoke,
      onCancel,
      openSurface: onOpenSurface,
      resolve: (actionId) => resolveActionAvailability({ actionId, allowedActions, interaction }),
      streams,
    }),
    [allowedActions, interaction, invoke, onCancel, onOpenSurface, streams],
  );

  const label = pluginLabel
    ? intl.formatMessage({ id: "pluginUi.native.from" }, { name: pluginLabel })
    : undefined;

  return (
    <section
      aria-label={label}
      className={cn(
        "flex min-w-0 flex-col gap-2 text-ui-base text-foreground",
        fillHeight && "h-full min-h-0 flex-1",
      )}
      data-phase={interaction.phase}
      data-testid="native-plugin-ui-view"
    >
      <NativePluginUiInteractionStatus interaction={interaction} />
      <NativePluginUiNodeView
        bindingScope={{ state }}
        collapsibleStorageKey={collapsibleStorageKey}
        node={view}
        runtime={runtime}
      />
    </section>
  );
}
