import { Download, Loader2, MoreHorizontal, Settings2, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.js";
import { Switch } from "@/components/ui/switch.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { pluginInitialsOf } from "@/settings/pluginInitials.js";

type InstalledPlugin = {
  id: string;
  kind: string;
  name: string;
  detail: string;
  enabled: boolean;
  exclusion?: "partial" | "all";
  excludedResources?: number;
};

/** 进行中的操作类型，决定行内显示「更新中…」还是「卸载中…」。 */
export type PiPluginPendingAction = "update" | "remove" | "toggle";

/**
 * 已安装 Pi 插件列表：统一单列行，名称 / 来源分两行，操作只留「更新」「⋯」「开关」。
 * 卸载与配置收进 ⋯ 菜单，避免每行出现醒目删除按钮；进行中的行给出扫光与文案。
 */
export function PiPluginInstalledCards({
  plugins,
  pendingId,
  pendingAction,
  flashed,
  hasUpdate,
  hasConfig,
  onUpdate,
  onConfigure,
  onRemove,
  onToggle,
}: {
  plugins: readonly InstalledPlugin[];
  pendingId: string | null;
  pendingAction?: PiPluginPendingAction | null;
  /** 刚装好或刚更新完的条目：播一次入场 / 高亮，避免不知道装到哪去了。 */
  flashed?: ReadonlySet<string>;
  hasUpdate: (id: string) => boolean;
  hasConfig: (id: string) => boolean;
  onUpdate: (id: string) => void;
  onConfigure: (id: string) => void;
  onRemove: (id: string) => void;
  onToggle: (id: string, enabled: boolean) => void;
}) {
  const { intl } = useZCodeIntl();
  return (
    <>
      {plugins.map((plugin) => {
        const update = hasUpdate(plugin.id);
        const configure = hasConfig(plugin.id);
        const busy = pendingId === plugin.id;
        // 启停只禁用开关，不把整行换成进度态，否则开关会在切换瞬间消失。
        const progress = busy && (pendingAction === "update" || pendingAction === "remove");
        const busyLabel =
          !progress || !pendingAction
            ? null
            : intl.formatMessage({
                id:
                  pendingAction === "remove"
                    ? "settings.plugins.pi.uninstalling"
                    : "settings.plugins.pi.updating",
              });
        return (
          <div
            key={plugin.id}
            data-testid="pi-plugin-row"
            data-plugin-id={plugin.id}
            data-state={busy ? "busy" : flashed?.has(plugin.id) ? "done" : undefined}
            aria-busy={busy || undefined}
            className={`relative flex min-w-0 shrink-0 items-center gap-2.5 overflow-hidden rounded-lg px-2 py-1.5 transition-colors ${
              busy ? "bg-surface" : "hover:bg-hover"
            } ${flashed?.has(plugin.id) ? "plugin-row-pulse" : ""}`}
          >
            <div
              aria-hidden="true"
              className="grid size-8 shrink-0 place-items-center rounded-lg bg-surface font-mono text-ui-xs font-semibold text-foreground-subtle"
            >
              {pluginInitialsOf(plugin.name)}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-center gap-1.5">
                <span className="truncate text-ui-base font-semibold text-foreground">
                  {plugin.name}
                </span>
                {update ? (
                  <span className="shrink-0 rounded-full bg-success/14 px-1.5 py-0.5 text-ui-xs leading-none text-success">
                    {intl.formatMessage({ id: "settings.plugins.pi.update" })}
                  </span>
                ) : null}
                {!plugin.enabled ? (
                  <span className="shrink-0 rounded-full bg-surface px-1.5 py-0.5 text-ui-xs leading-none text-foreground-subtlest">
                    {intl.formatMessage({ id: "settings.plugins.detail.disabled" })}
                  </span>
                ) : null}
              </div>
              <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-ui-sm text-foreground-subtlest">
                {plugin.detail ? <span className="truncate font-mono">{plugin.detail}</span> : null}
                <span aria-hidden="true">·</span>
                <span className="shrink-0">
                  {intl.formatMessage({
                    id:
                      plugin.kind === "extension"
                        ? "settings.plugins.pi.kind.extension"
                        : "settings.plugins.pi.kind.package",
                  })}
                </span>
                {plugin.enabled && plugin.exclusion ? (
                  <span
                    title={intl.formatMessage({ id: "settings.plugins.pi.excluded.hint" })}
                    className="shrink-0 text-warning"
                  >
                    {plugin.exclusion === "all"
                      ? intl.formatMessage({ id: "settings.plugins.pi.excluded.all" })
                      : intl.formatMessage(
                          { id: "settings.plugins.pi.excluded.partial" },
                          { count: plugin.excludedResources ?? 0 },
                        )}
                  </span>
                ) : null}
              </div>
            </div>
            {progress ? (
              <span className="flex shrink-0 items-center gap-1.5 pr-1 text-ui-sm text-foreground-subtle">
                <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                {busyLabel}
              </span>
            ) : (
              <div className="flex shrink-0 items-center gap-1.5">
                {update ? (
                  <Button type="button" size="sm" onClick={() => onUpdate(plugin.id)}>
                    <Download aria-hidden="true" />
                    {intl.formatMessage({ id: "settings.plugins.pi.update" })}
                  </Button>
                ) : null}
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="size-7 p-0"
                      data-testid="pi-plugin-menu"
                      data-plugin-id={plugin.id}
                      aria-label={intl.formatMessage({ id: "settings.plugins.store.menu.label" })}
                    >
                      <MoreHorizontal className="size-4" aria-hidden="true" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="min-w-36">
                    {configure ? (
                      <DropdownMenuItem
                        data-testid="pi-plugin-menu-configure"
                        onSelect={() => onConfigure(plugin.id)}
                      >
                        <Settings2 className="size-4" aria-hidden="true" />
                        {intl.formatMessage({ id: "settings.plugins.pi.configure" })}
                      </DropdownMenuItem>
                    ) : null}
                    <DropdownMenuItem
                      data-testid="pi-plugin-menu-remove"
                      variant="destructive"
                      onSelect={() => onRemove(plugin.id)}
                    >
                      <Trash2 className="size-4" aria-hidden="true" />
                      {intl.formatMessage({ id: "settings.plugins.detail.uninstall" })}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
                <Switch
                  checked={plugin.enabled}
                  disabled={busy}
                  data-testid={`pi-plugin-switch-${plugin.kind}`}
                  onCheckedChange={(enabled) => onToggle(plugin.id, enabled)}
                />
              </div>
            )}
            {busy ? <span aria-hidden="true" className="plugin-row-progress" /> : null}
          </div>
        );
      })}
    </>
  );
}
