import { Check, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { FEATURED_THEMES } from "@/settings/PiPluginCardVisuals.js";
import { pluginInitialsOf } from "@/settings/pluginInitials.js";
import { useCompletionFlash } from "@/settings/pluginRowMotion.js";

/**
 * 官方推荐行：和已安装、目录列表共用同一行骨架，
 * 特色标签（计划模式等）保留为标题旁的小徽标，说明文字进 title。
 */
export function PiRecommendedRow({
  source,
  name,
  description,
  tag,
  installed,
  busy,
  pending,
  onInstall,
}: {
  source: string;
  name: string;
  description: string;
  tag: string;
  installed: boolean;
  busy: boolean;
  pending: string | "all" | null;
  onInstall: (source: string) => void;
}) {
  const { intl } = useZCodeIntl();
  const theme = FEATURED_THEMES[source];
  const flash = useCompletionFlash(busy, installed);
  return (
    <div
      data-testid="pi-plugin-recommended-row"
      data-plugin-source={source}
      aria-busy={busy || undefined}
      title={intl.formatMessage({ id: description })}
      className={`relative flex min-w-0 shrink-0 items-center gap-2.5 overflow-hidden rounded-lg px-2 py-1.5 transition-colors ${
        busy ? "bg-surface" : "hover:bg-hover"
      } ${flash ? "plugin-row-pulse" : ""}`}
    >
      <div
        aria-hidden="true"
        className="grid size-8 shrink-0 place-items-center rounded-lg bg-surface font-mono text-ui-xs font-semibold text-foreground-subtle"
      >
        {pluginInitialsOf(name)}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-ui-base font-semibold text-foreground">{name}</span>
          <span
            className={`shrink-0 rounded-full border px-1.5 py-0.5 text-ui-xs leading-none font-semibold ${
              theme?.badge ?? "border-border bg-surface text-foreground-subtle"
            }`}
          >
            {intl.formatMessage({ id: tag })}
          </span>
          {installed ? (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-success/14 px-1.5 py-0.5 text-ui-xs leading-none text-success">
              <Check className="size-3" aria-hidden="true" />
              {intl.formatMessage({ id: "settings.plugins.pi.recommended.installed" })}
            </span>
          ) : null}
        </div>
        <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-ui-sm text-foreground-subtlest">
          <span className="truncate font-mono">{source}</span>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {installed ? null : (
          <Button
            type="button"
            size="sm"
            disabled={pending !== null}
            onClick={() => onInstall(source)}
          >
            {busy ? <Loader2 className="size-3.5 animate-spin" aria-hidden="true" /> : null}
            {busy
              ? intl.formatMessage({ id: "settings.plugins.pi.recommended.installing" })
              : intl.formatMessage({ id: "settings.plugins.pi.recommended.install" })}
          </Button>
        )}
      </div>
      {busy ? <span aria-hidden="true" className="plugin-row-progress" /> : null}
    </div>
  );
}
