import { useState } from "react";
import { NativePluginSessionSlotBody } from "./NativePluginSessionSlotItems.js";
import { NativePluginSessionSlotEntryList } from "./NativePluginSessionSlotEntryList.js";
import { useNativePluginToolDetailEntries } from "./NativePluginToolDetailProvider.js";

interface NativePluginToolDetailItemsProps {
  workspacePath: string;
  workspaceIdentity?: string | undefined;
  remoteSessionId?: string | undefined;
  /** 会话 id 只用于快照目标；列举由会话级 provider 做一次。 */
  sessionId: string | null;
  /**
   * 这次工具调用所属的稳定消息身份（行上的 `assistantResponseId`）。行没有该身份时
   * （旧快照、流式未落盘）不挂载：无法证明目标的入口不该出现。
   */
  messageId: string | null | undefined;
  /** 工具调用的稳定身份（行上的 `toolCallId`）；缺省同样不挂载。 */
  toolCallId: string | null | undefined;
  className?: string | undefined;
}

/**
 * 真实工具摘要行里的插件入口（`session.tool.detail`）
 * （见 docs/specs/picode-native-plugin-session-tool-detail.md）。
 *
 * 挂在共享工具行的摘要行尾（`ToolCallBlock` 的 summary trailing），因此桌面与配对 Web 复用
 * 同一份实现与同一份可见性规则。入口只放图标，标题作为无障碍名与提示，不撑宽工具标题。
 * 贡献来自会话级 provider（一次列举），这里只为真实手势打开一次快照，并把**手势那一刻**的
 * `messageId` 与 `toolCallId` 冻结进本次目标：此后行被回收成另一条消息/调用、会话切换或
 * 端口换代都不会把已打开的浮层重定向到别的目标。
 */
export function NativePluginToolDetailItems({
  className,
  messageId,
  remoteSessionId,
  sessionId,
  toolCallId,
  workspaceIdentity,
  workspacePath,
}: NativePluginToolDetailItemsProps) {
  const entries = useNativePluginToolDetailEntries();
  /** 打开目标在真实手势时冻结：两个身份都取自那一刻的行，不再跟随 props 变化。 */
  const [open, setOpen] = useState<{
    id: string;
    messageId: string;
    toolCallId: string;
  } | null>(null);
  if (!sessionId || !messageId || !toolCallId || !entries || entries.length === 0) return null;
  return (
    <span
      data-testid="native-plugin-tool-detail"
      className={className ?? "inline-flex min-w-0 items-center gap-1 empty:hidden"}
    >
      <NativePluginSessionSlotEntryList
        compact
        entries={entries}
        onOpenChange={(id) => setOpen(id === null ? null : { id, messageId, toolCallId })}
        openId={open?.id ?? null}
        slot="session.tool.detail"
        renderBody={(entry) =>
          open ? (
            <NativePluginSessionSlotBody
              entry={entry}
              messageId={open.messageId}
              remoteSessionId={remoteSessionId}
              sessionId={sessionId}
              slot="session.tool.detail"
              toolCallId={open.toolCallId}
              workspaceIdentity={workspaceIdentity}
              workspacePath={workspacePath}
            />
          ) : null
        }
      />
    </span>
  );
}
