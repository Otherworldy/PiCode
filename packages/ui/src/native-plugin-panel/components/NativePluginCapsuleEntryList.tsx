import { PuzzleIcon } from "lucide-react";
import { cn } from "@/components/lib/utils.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import type { NativePluginCapsuleRef } from "../contract.js";
import { buildNativePluginCapsuleEntryId } from "../domain/capsule.js";

/**
 * 收起态胶囊里的插件入口：每个胶囊贡献一个紧凑入口，与宿主摘要行并排。
 *
 * 标题与插件来源都来自已授权快照，客户端不自造名称；点击只把本次要展开的贡献交给
 * 上层（开合属于本客户端），不产生任何动作调用。
 */
export function NativePluginCapsuleEntryList({
  entries,
  onSelect,
  selectedId,
}: {
  entries: readonly NativePluginCapsuleRef[];
  onSelect: (contribution: NativePluginCapsuleRef) => void;
  selectedId?: string | undefined;
}) {
  const { intl } = useZCodeIntl();
  if (entries.length === 0) return null;
  return (
    <div
      data-testid="native-plugin-capsule-entry"
      className="flex min-w-0 shrink items-center gap-1 pl-1"
    >
      {entries.map((entry) => {
        const id = buildNativePluginCapsuleEntryId(entry);
        return (
          <button
            key={id}
            type="button"
            data-capsule-entry={id}
            aria-pressed={id === selectedId}
            aria-label={intl.formatMessage(
              { id: "nativePluginPanel.capsuleEntry" },
              { pluginId: entry.pluginId, title: entry.title },
            )}
            className={cn(
              "inline-flex h-6 max-w-40 min-w-0 shrink items-center gap-1 rounded-full border px-1.5 text-ui-sm transition-colors",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-input-border-focused)]",
              id === selectedId
                ? "border-[var(--color-input-border-focused)] bg-[var(--color-selected)]"
                : "border-[var(--color-popover-border)] bg-[var(--color-surface)] hover:bg-[var(--color-hover)]",
            )}
            onClick={() => onSelect(entry)}
          >
            <PuzzleIcon
              aria-hidden
              className="size-3.5 shrink-0 text-[var(--color-foreground-subtle)]"
            />
            <span className="min-w-0 truncate">{entry.title}</span>
            <span className="max-w-[45%] shrink truncate text-ui-xs text-[var(--color-foreground-subtlest)]">
              {entry.pluginId}
            </span>
          </button>
        );
      })}
    </div>
  );
}
