import { Check, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { pluginInitialsOf } from "@/settings/pluginInitials.js";
import { useCompletionFlash } from "@/settings/pluginRowMotion.js";

/**
 * Pi 目录条目行：与已安装列表同一副骨架（字母头像 + 名称 / 来源两行 + 右侧动作），
 * 目录卡片式的图片、描述、命令行提示都不再出现，描述改由 title 提供。
 */
export function PiPluginCatalogRow({
  item,
  installed,
  busy,
  pending,
  onInstall,
}: {
  item: {
    name: string;
    description: string;
    version: string;
    source: string;
    publishedAt?: string;
    publisher?: string;
    repository?: string;
    image?: string;
    kinds?: readonly ("extension" | "skill" | "theme" | "prompt")[];
  };
  installed: boolean;
  busy: boolean;
  pending: string | "all" | null;
  onInstall: (source: string) => void;
}) {
  const { intl } = useZCodeIntl();
  // 安装完成后目录行不会换位置，只能靠一次高亮告诉用户「就在这装好了」。
  const flash = useCompletionFlash(busy, installed);
  const kind = item.kinds?.[0];
  const kindLabel = intl.formatMessage({
    id:
      kind === "extension"
        ? "settings.plugins.pi.kind.extension"
        : "settings.plugins.pi.kind.package",
  });
  return (
    <div
      data-testid="pi-plugin-catalog-row"
      data-plugin-source={item.source}
      aria-busy={busy || undefined}
      title={item.description || undefined}
      className={`relative flex min-w-0 shrink-0 items-center gap-2.5 overflow-hidden rounded-lg px-2 py-1.5 transition-colors ${
        busy ? "bg-surface" : "hover:bg-hover"
      } ${flash ? "plugin-row-pulse" : ""}`}
    >
      <div
        aria-hidden="true"
        className="grid size-8 shrink-0 place-items-center rounded-lg bg-surface font-mono text-ui-xs font-semibold text-foreground-subtle"
      >
        {pluginInitialsOf(item.name)}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-ui-base font-semibold text-foreground">{item.name}</span>
          {item.version ? (
            <span className="shrink-0 rounded-full bg-surface px-1.5 py-0.5 font-mono text-ui-xs leading-none text-foreground-subtle">
              v{item.version}
            </span>
          ) : null}
          {installed ? (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-success/14 px-1.5 py-0.5 text-ui-xs leading-none text-success">
              <Check className="size-3" aria-hidden="true" />
              {intl.formatMessage({ id: "settings.plugins.pi.recommended.installed" })}
            </span>
          ) : null}
        </div>
        <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-ui-sm text-foreground-subtlest">
          <span className="truncate font-mono">{item.source}</span>
          <span aria-hidden="true">·</span>
          <span className="shrink-0">{kindLabel}</span>
          {item.publisher ? (
            <>
              <span aria-hidden="true">·</span>
              <span className="truncate">{item.publisher}</span>
            </>
          ) : null}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {installed ? null : (
          <Button
            type="button"
            size="sm"
            disabled={pending !== null}
            onClick={() => onInstall(item.source)}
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
