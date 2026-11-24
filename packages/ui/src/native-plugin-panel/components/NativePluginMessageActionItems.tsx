import { useState } from "react";
import { useNativePluginMessageActionEntries } from "./NativePluginMessageActionsProvider.js";
import { NativePluginSessionSlotBody } from "./NativePluginSessionSlotItems.js";
import { NativePluginSessionSlotEntryList } from "./NativePluginSessionSlotEntryList.js";

interface NativePluginMessageActionItemsProps {
  workspacePath: string;
  workspaceIdentity?: string | undefined;
  remoteSessionId?: string | undefined;
  /** 会话 id 只用于快照目标；列举由会话级 provider 做一次。 */
  sessionId: string | null;
  /**
   * 这条消息的稳定身份（`entityId`）。没有身份的行（流式未落盘、聚合行、通知行）不挂载：
   * 无法证明目标的入口不该出现。
   */
  messageId: string | null | undefined;
  className?: string | undefined;
}

/**
 * 会话消息操作栏里的插件入口组
 * （见 docs/specs/picode-native-plugin-session-message-actions.md）。
 *
 * 挂在真实消息操作栏内部（用户行与助手正文行的既有 `MessageActions`），因此桌面沿用行 hover／
 * focus 揭示、无 hover 的窄屏常显，不新增第二套布局或可见性规则。贡献来自会话级 provider
 * （一次列举），这里只为真实手势打开一次快照，并把**手势那一刻**的 `messageId` 冻结进本次
 * 目标：此后行被回收成另一条消息、会话切换或端口换代都不会把已打开的浮层重定向到别的消息。
 */
export function NativePluginMessageActionItems({
  className,
  messageId,
  remoteSessionId,
  sessionId,
  workspaceIdentity,
  workspacePath,
}: NativePluginMessageActionItemsProps) {
  const entries = useNativePluginMessageActionEntries();
  /** 打开目标在真实手势时冻结：`messageId` 取自那一刻的行，不再跟随 props 变化。 */
  const [open, setOpen] = useState<{ id: string; messageId: string } | null>(null);
  if (!sessionId || !messageId || !entries || entries.length === 0) return null;
  return (
    <span
      data-testid="native-plugin-message-actions"
      className={className ?? "flex min-w-0 items-center gap-1 empty:hidden"}
    >
      <NativePluginSessionSlotEntryList
        entries={entries}
        onOpenChange={(id) => setOpen(id === null ? null : { id, messageId })}
        openId={open?.id ?? null}
        slot="session.message.actions"
        renderBody={(entry) =>
          open ? (
            <NativePluginSessionSlotBody
              entry={entry}
              messageId={open.messageId}
              remoteSessionId={remoteSessionId}
              sessionId={sessionId}
              slot="session.message.actions"
              workspaceIdentity={workspaceIdentity}
              workspacePath={workspacePath}
            />
          ) : null
        }
      />
    </span>
  );
}
