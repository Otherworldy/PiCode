import { useCallback, useMemo, useReducer, useRef } from "react";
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
  /** 显式类型化调用回调；只在真实用户手势后调用一次。 */
  onInvoke: NativePluginUiInvokeHandler;
  /** 插件展示名，仅用于无障碍标注来源。 */
  pluginLabel?: string;
  /** 宿主已按 SDK 校验的声明树。 */
  view: NativePluginUiNode;
}

/**
 * 插件声明的宿主组件视图。视图是派生数据：本组件只持有在途/失败交互状态，
 * 不缓存快照、不订阅、不拉取数据，也不写任何领域状态。
 */
export function NativePluginUiView({
  allowedActions,
  onInvoke,
  pluginLabel,
  view,
}: NativePluginUiViewProps) {
  const { intl } = useZCodeIntl();
  const [interaction, dispatch] = useReducer(reduceInteraction, INITIAL_INTERACTION);
  // 同一 tick 内的重复点击也要被挡住；可见状态仍由 interaction 单点持有。
  const pendingLockRef = useRef<string | null>(null);

  const invoke = useCallback(
    (actionId: string, gesture: NativePluginUiGesture) => {
      if (pendingLockRef.current !== null) return;
      if (!allowedActions.includes(actionId)) return;
      // 只把真实受信点击/提交转成调用：程序化或非受信事件不送到宿主。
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
          // 回调抛错表示宿主没有交付回执；渲染器不猜测领域结果，也不重试。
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
      resolve: (actionId) => resolveActionAvailability({ actionId, allowedActions, interaction }),
    }),
    [allowedActions, interaction, invoke],
  );

  const label = pluginLabel
    ? intl.formatMessage({ id: "pluginUi.native.from" }, { name: pluginLabel })
    : undefined;

  return (
    <section
      aria-label={label}
      className="flex min-w-0 flex-col gap-2 text-ui-base text-foreground"
      data-phase={interaction.phase}
      data-testid="native-plugin-ui-view"
    >
      <NativePluginUiInteractionStatus interaction={interaction} />
      <NativePluginUiNodeView node={view} runtime={runtime} />
    </section>
  );
}
