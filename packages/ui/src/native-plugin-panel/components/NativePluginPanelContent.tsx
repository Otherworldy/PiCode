import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { NativePluginUiView, type NativePluginUiInvokeHandler } from "@/native-plugin-ui/index.js";
import type {
  NativePluginPanelSnapshot,
  NativePluginPanelSnapshotState,
  ReadColdHistory,
} from "../contract.js";
import {
  withNativePluginComposerContextActions,
  type DeliverComposerContext,
} from "../domain/inputContext.js";
import { selectNativePluginPanelAllowedActions } from "../domain/panelRunner.js";
import { NativePluginColdHistory } from "./NativePluginColdHistory.js";

/** 没有执行端口时（含静态面板）一律按未授权拒绝：声明可见，但绝不发请求。 */
const NO_ALLOWED_ACTIONS: readonly string[] = [];
const rejectPanelAction: NativePluginUiInvokeHandler = () =>
  Promise.resolve({ code: "not-authorized", retryable: false, status: "rejected" });

function PanelNotice({ message }: { message: string }) {
  return (
    <div
      role="status"
      className="flex h-full min-h-0 items-center justify-center px-4 py-6 text-center text-ui-sm text-foreground-subtle"
    >
      {message}
    </div>
  );
}

/**
 * 面板快照的呈现层：只读一份已校验的声明树。
 * 校验失败的视树没有快照，渲染说明文案而不是任何插件节点。
 *
 * 可触发动作只来自本快照的 runner 授权子集；静态面板没有句柄，声明保留文案但全部禁用。
 * 没有执行端口时同样零授权（fail closed），不靠回调里的拒绝兜底。
 */
export function NativePluginPanelContent({
  onAddComposerContext,
  onInvoke,
  onReadHistory,
  snapshot,
  status,
}: {
  onAddComposerContext?: DeliverComposerContext | undefined;
  onInvoke?: NativePluginUiInvokeHandler;
  onReadHistory?: ReadColdHistory | undefined;
  snapshot: NativePluginPanelSnapshot | null;
  status: NativePluginPanelSnapshotState["status"];
}) {
  const { intl } = useZCodeIntl();

  if (status === "ready" && snapshot) {
    const actions = withNativePluginComposerContextActions({
      view: snapshot.view,
      plugin: snapshot.panel,
      allowedActions: onInvoke ? selectNativePluginPanelAllowedActions(snapshot) : NO_ALLOWED_ACTIONS,
      onInvoke: onInvoke ?? rejectPanelAction,
      ...(onAddComposerContext ? { add: onAddComposerContext } : {}),
    });
    return (
      <div
        className="min-h-0 flex-1 overflow-y-auto px-4 py-3"
        data-testid="native-plugin-panel-content"
      >
        <NativePluginUiView
          allowedActions={actions.allowedActions}
          onInvoke={actions.invoke}
          pluginLabel={snapshot.panel.pluginId}
          view={snapshot.view}
        />
        {snapshot.coldHistoryAvailable && onReadHistory ? (
          <NativePluginColdHistory read={onReadHistory} />
        ) : null}
      </div>
    );
  }
  if (status === "invalid-view") {
    return <PanelNotice message={intl.formatMessage({ id: "nativePluginPanel.invalidView" })} />;
  }
  if (status === "unavailable") {
    return <PanelNotice message={intl.formatMessage({ id: "nativePluginPanel.unavailable" })} />;
  }
  return <PanelNotice message={intl.formatMessage({ id: "nativePluginPanel.loading" })} />;
}
