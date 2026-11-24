import type { ReactNode } from "react";
import { MoreHorizontal, Pencil, PlugZap, Plus, Search, Star, Trash2 } from "lucide-react";
import type { CatalogProviderProjection } from "@/settings/modelCatalogFilters.js";
import { Button } from "@/components/ui/button.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.js";
import { Input } from "@/components/ui/input.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { SettingsResourceList } from "@/settings/SettingsResourceGroup.js";

type CatalogProvider = CatalogProviderProjection;

const CHIP_CLASS =
  "rounded-md bg-surface px-1.5 py-0.5 text-ui-sm text-foreground-subtle ring-1 ring-border";

/** 供应商页签的搜索与行操作；目录读取与 mutation 仍由设置页持有。 */
export function ProviderCatalogList({
  providers,
  totalCount,
  loading,
  busy,
  defaultProviderId,
  query,
  onQueryChange,
  onAdd,
  toolbarAction,
  onSetDefault,
  onEdit,
  onTest,
  onDelete,
}: {
  providers: readonly CatalogProvider[];
  totalCount: number;
  loading: boolean;
  busy: boolean;
  defaultProviderId?: string;
  query: string;
  onQueryChange: (query: string) => void;
  onAdd: () => void;
  toolbarAction?: ReactNode;
  onSetDefault: (provider: CatalogProviderProjection) => void;
  onEdit: (provider: NonNullable<CatalogProviderProjection["configured"]>) => void;
  onTest: (provider: NonNullable<CatalogProviderProjection["configured"]>) => void;
  onDelete: (provider: NonNullable<CatalogProviderProjection["configured"]>) => void;
}) {
  const { intl } = useZCodeIntl();
  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-foreground-subtlest" />
          <Input
            size="lg"
            type="search"
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            placeholder={intl.formatMessage({ id: "settings.modelProvider.pi.searchProviders" })}
            aria-label={intl.formatMessage({ id: "settings.modelProvider.pi.searchProviders" })}
            data-testid="pi-provider-search"
            className="pl-8"
          />
        </div>
        <div className="flex items-center gap-2">
          {toolbarAction}
          <Button type="button" size="lg" onClick={onAdd}>
            <Plus />
            {intl.formatMessage({ id: "settings.modelProvider.add" })}
          </Button>
        </div>
      </div>
      {loading ? (
        <p className="text-ui-base text-foreground-subtle">
          {intl.formatMessage({ id: "settings.modelProvider.pi.loading" })}
        </p>
      ) : totalCount === 0 ? (
        <p className="text-ui-base text-foreground-subtle">
          {intl.formatMessage({ id: "settings.modelProvider.pi.empty" })}
        </p>
      ) : providers.length === 0 ? (
        <p className="text-ui-base text-foreground-subtle">
          {intl.formatMessage({ id: "settings.modelProvider.pi.noSearchResults" })}
        </p>
      ) : (
        <SettingsResourceList
          items={providers}
          getKey={(provider) => provider.id}
          renderItem={(provider) => {
            const isDefault = defaultProviderId === provider.id;
            return (
              <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-4 py-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="truncate text-ui-base font-medium">{provider.name}</span>
                    {isDefault ? (
                      <span className={CHIP_CLASS}>
                        {intl.formatMessage({ id: "settings.modelProvider.pi.default" })}
                      </span>
                    ) : null}
                    <span className="rounded-md bg-surface px-1.5 py-0.5 font-mono text-ui-sm text-foreground-subtle ring-1 ring-border">
                      {provider.api}
                    </span>
                  </div>
                  <div className="mt-1 truncate text-ui-sm text-foreground-subtle">
                    {provider.models.length > 0
                      ? provider.models
                          .map((model) =>
                            model.api && model.api !== provider.api
                              ? `${model.id} (${model.api})`
                              : model.id,
                          )
                          .join(" · ")
                      : provider.id}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  {!isDefault && provider.models[0] ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="lg"
                      disabled={busy}
                      onClick={() => onSetDefault(provider)}
                    >
                      <Star />
                      {intl.formatMessage({ id: "settings.modelProvider.pi.setDefault" })}
                    </Button>
                  ) : null}
                  {provider.configured ? (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-lg"
                          aria-label={intl.formatMessage({
                            id: "settings.modelProvider.pi.moreActions",
                          })}
                          data-testid={`pi-provider-more-${provider.id}`}
                        >
                          <MoreHorizontal />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="min-w-40">
                        <DropdownMenuItem onSelect={() => onEdit(provider.configured!)}>
                          <Pencil className="size-3.5" />
                          {intl.formatMessage({ id: "settings.modelProvider.edit" })}
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => onTest(provider.configured!)}>
                          <PlugZap className="size-3.5" />
                          {intl.formatMessage({ id: "settings.modelProvider.pi.testConnection" })}
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => onDelete(provider.configured!)}>
                          <Trash2 className="size-3.5" />
                          {intl.formatMessage({ id: "settings.modelProvider.delete" })}
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  ) : null}
                </div>
              </div>
            );
          }}
        />
      )}
    </section>
  );
}
