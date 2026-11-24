import { useMemo, useState } from "react";
import { useOptionalServices } from "@/hooks/useServices.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import {
  buildNativePluginSessionMountEntryId,
  isNativePluginSessionMountSupported,
  projectNativePluginSessionMountRefs,
  type NativePluginSessionMountRef,
  type NativePluginSessionMountSlot,
} from "../domain/sessionSlot.js";
import {
  useNativePluginPanelList,
  useNativePluginPanelSnapshot,
} from "../hooks/useNativePluginPanel.js";
import type {
  DeliverComposerContext,
  NativePluginComposerContextHandler,
} from "../domain/inputContext.js";
import { NativePluginPanelContent } from "./NativePluginPanelContent.js";
import { NativePluginSessionSlotEntryList } from "./NativePluginSessionSlotEntryList.js";

interface NativePluginSessionSlotTargetProps {
  workspacePath: string;
  workspaceIdentity?: string | undefined;
  remoteSessionId?: string | undefined;
  /** 挂载点都是会话级扩展点；草稿态（null）不列举也不渲染。 */
  sessionId: string | null;
  onAddComposerContext?: NativePluginComposerContextHandler | undefined;
  /**
   * 选中消息身份（`session.message.actions` / `session.tool.detail`）：由调用方在手势那一刻
   * 冻结后传入，只用于打开快照时向 Host 证明目标；其它挂载点不传。
   */
  messageId?: string | undefined;
  /**
   * 选中工具调用身份（`session.tool.detail`）：与 `messageId` 同一手势冻结，只用于证明这次
   * 工具调用属于那条消息；其它挂载点不传。
   */
  toolCallId?: string | undefined;
}

/**
 * 会话页头顶部的插件入口条
 * （见 docs/specs/picode-native-plugin-session-header-composer.md）。
 *
 * 挂在 pane chrome 之后、会话滚动容器之前；没有贡献时整条不渲染，pane 高度不变。
 */
export function NativePluginSessionHeaderItems(props: NativePluginSessionSlotTargetProps) {
  return (
    <div data-testid="native-plugin-session-header" className="min-w-0 px-2 empty:hidden">
      <NativePluginSessionSlotItems {...props} slot="session.header" />
    </div>
  );
}

/**
 * composer 工具条的插件入口组（同一份规范）。
 *
 * 挂在 `data-composer-leading-content` 行内、模式与后台任务入口之后；没有贡献时不渲染，
 * 不改变既有工具条的高度与顺序。
 */
export function NativePluginComposerToolbarItems(props: NativePluginSessionSlotTargetProps) {
  return (
    <span
      data-testid="native-plugin-composer-toolbar"
      className="flex min-w-0 items-center gap-1 empty:hidden"
    >
      <NativePluginSessionSlotItems {...props} slot="session.composer.toolbar" />
    </span>
  );
}

/**
 * 挂载点守卫：会话、宿主服务上下文与目录可用性都在这里收口，因此未装配时不发任何请求。
 * 列举与打开复用会话面板的既有生命周期（同一受信端口、同一代次丢弃规则）。
 */
function NativePluginSessionSlotItems(
  props: NativePluginSessionSlotTargetProps & { slot: NativePluginSessionMountSlot },
) {
  const services = useOptionalServices();
  const { sessionId } = props;
  if (!services || sessionId === null || !isNativePluginSessionMountSupported(props.slot)) {
    return null;
  }
  return <ConnectedSessionSlotItems {...props} sessionId={sessionId} />;
}

function ConnectedSessionSlotItems({
  onAddComposerContext,
  remoteSessionId,
  sessionId,
  slot,
  workspaceIdentity,
  workspacePath,
}: NativePluginSessionSlotTargetProps & { slot: NativePluginSessionMountSlot; sessionId: string }) {
  const list = useNativePluginPanelList({
    enabled: true,
    remoteSessionId,
    sessionId,
    slot,
    workspaceIdentity,
    workspacePath,
  });
  // 开合属于本端：同一挂载点同时最多一个浮层，关闭即卸载正文并交还实例句柄。
  const [openId, setOpenId] = useState<string | null>(null);
  const entries = useMemo(
    () => projectNativePluginSessionMountRefs({ panels: list.panels, slot }),
    [list.panels, slot],
  );
  return (
    <NativePluginSessionSlotEntryList
      entries={entries}
      onOpenChange={setOpenId}
      openId={openId}
      slot={slot}
      renderBody={(entry) => (
        <NativePluginSessionSlotBody
          entry={entry}
          onAddComposerContext={onAddComposerContext}
          remoteSessionId={remoteSessionId}
          sessionId={sessionId}
          slot={slot}
          workspaceIdentity={workspaceIdentity}
          workspacePath={workspacePath}
        />
      )}
    />
  );
}

/**
 * 浮层正文：挂载即按本次手势选择的贡献与显式扩展点读一次有界快照。
 * 可触发动作只来自本次快照的 runner 授权子集，静态贡献保留文案但全部禁用；
 * 关合、换会话或端口换代都卸载并交还实例句柄，不缓存快照也不重放动作。
 */
export function NativePluginSessionSlotBody({
  entry,
  messageId,
  onAddComposerContext,
  remoteSessionId,
  sessionId,
  slot,
  toolCallId,
  workspaceIdentity,
  workspacePath,
}: NativePluginSessionSlotTargetProps & {
  entry: NativePluginSessionMountRef;
  sessionId: string;
  slot: NativePluginSessionMountSlot;
}) {
  const { intl } = useZCodeIntl();
  const state = useNativePluginPanelSnapshot({
    contributionId: entry.contributionId,
    enabled: true,
    ...(messageId ? { messageId } : {}),
    pluginId: entry.pluginId,
    remoteSessionId,
    sessionId,
    slot,
    ...(toolCallId ? { toolCallId } : {}),
    workspaceIdentity,
    workspacePath,
  });
  const { snapshot } = state;
  const addComposerContext: DeliverComposerContext | undefined =
    slot === "session.composer.toolbar" && snapshot && onAddComposerContext
      ? (request) => state.addComposerContext(snapshot, request, () => onAddComposerContext(request))
      : undefined;
  return (
    <section
      aria-label={intl.formatMessage(
        { id: "nativePluginPanel.sessionSlotBody" },
        { pluginId: entry.pluginId, title: entry.title },
      )}
      data-session-slot-contribution={buildNativePluginSessionMountEntryId(entry)}
      data-testid="native-plugin-session-slot-body"
      className="flex min-h-0 min-w-0 flex-col"
    >
      <NativePluginPanelContent
        onAddComposerContext={addComposerContext}
        onInvoke={state.invoke}
        onReadHistory={state.readHistory}
        snapshot={snapshot}
        status={state.status}
      />
    </section>
  );
}
