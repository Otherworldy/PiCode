import { PuzzleIcon } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/components/lib/utils.js";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import {
  buildNativePluginSessionMountEntryId,
  type NativePluginSessionMountRef,
  type NativePluginSessionMountSlot,
} from "../domain/sessionSlot.js";

/** 每个挂载点有自己的无障碍文案：同一贡献出现在页头、工具条或消息操作栏时能区分位置。 */
const ENTRY_LABEL_MESSAGE_IDS: Record<NativePluginSessionMountSlot, string> = {
  "session.composer.toolbar": "nativePluginPanel.composerToolbarEntry",
  "session.header": "nativePluginPanel.sessionHeaderEntry",
  "session.message.actions": "nativePluginPanel.messageActionEntry",
  "session.tool.detail": "nativePluginPanel.toolDetailEntry",
};

interface NativePluginSessionSlotEntryListProps {
  entries: readonly NativePluginSessionMountRef[];
  /** 只在该入口的浮层打开时调用：正文随手势挂载，关闭即卸载并交还实例。 */
  renderBody: (entry: NativePluginSessionMountRef) => ReactNode;
  /** 打开状态由持有实例生命周期的调用方持有：同一挂载点同时最多一个浮层。 */
  openId: string | null;
  onOpenChange: (openId: string | null) => void;
  slot: NativePluginSessionMountSlot;
  /** 工具摘要行尾只放图标入口：标题作为无障碍名与提示，不再撑宽器带行。 */
  compact?: boolean;
}

/**
 * 页头与输入工具栏的插件入口组（见 docs/specs/picode-native-plugin-session-header-composer.md）。
 *
 * 每个贡献一个紧凑入口，点击打开本端浮层。开合属于本客户端，不跨端同步、不写回宿主；
 * 这里不读服务、不持有授权或快照，只按调用方给出的打开状态渲染。
 */
export function NativePluginSessionSlotEntryList({
  compact = false,
  entries,
  onOpenChange,
  openId,
  renderBody,
  slot,
}: NativePluginSessionSlotEntryListProps) {
  const { intl } = useZCodeIntl();
  if (entries.length === 0) return null;
  return (
    <div data-session-slot={slot} className="flex min-w-0 items-center gap-1">
      {entries.map((entry) => {
        const id = buildNativePluginSessionMountEntryId(entry);
        const open = openId === id;
        const title = entry.title;
        return (
          <Popover key={id} open={open} onOpenChange={(next) => onOpenChange(next ? id : null)}>
            <PopoverTrigger asChild>
              <button
                type="button"
                data-session-slot-entry={id}
                aria-label={intl.formatMessage(
                  { id: ENTRY_LABEL_MESSAGE_IDS[slot] },
                  { pluginId: entry.pluginId, title },
                )}
                className={cn(
                  // 窄屏（配对 Web 与手机宽度）先收窄标题上限，桌面再放宽；标题始终可截断。
                  compact
                    ? "inline-flex size-6 shrink-0 items-center justify-center rounded-md border text-ui-sm transition-colors"
                    : "inline-flex h-7 max-w-28 min-w-0 shrink items-center gap-1 rounded-md border px-1.5 text-ui-sm transition-colors sm:max-w-40",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-input-border-focused)]",
                  open
                    ? "border-[var(--color-input-border-focused)] bg-[var(--color-selected)]"
                    : "border-[var(--color-popover-border)] bg-[var(--color-surface)] hover:bg-[var(--color-hover)]",
                )}
                title={compact ? title : undefined}
              >
                <PuzzleIcon
                  aria-hidden
                  className="size-3.5 shrink-0 text-[var(--color-foreground-subtle)]"
                />
                {compact ? null : <span className="min-w-0 truncate">{title}</span>}
              </button>
            </PopoverTrigger>
            <PopoverContent
              align="start"
              aria-label={intl.formatMessage(
                { id: "nativePluginPanel.sessionSlotBody" },
                { pluginId: entry.pluginId, title },
              )}
              className="w-[min(22rem,calc(100vw-1.5rem))] max-h-[60vh] gap-0 overflow-hidden p-0"
              data-testid="native-plugin-session-slot-popover"
              side="bottom"
            >
              {open ? renderBody(entry) : null}
            </PopoverContent>
          </Popover>
        );
      })}
    </div>
  );
}
