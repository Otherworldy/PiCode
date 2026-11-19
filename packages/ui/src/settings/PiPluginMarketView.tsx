import {
  PI_PLUGIN_CATALOG_PAGE_SIZE,
  isRecommendedPiPluginInstalled,
  piPluginInstallSourceInstalled,
  type RecommendedPiPluginSource,
} from "@picode/shared";
import { Loader2, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { PiRecommendedRow } from "@/settings/PiRecommendedRow.js";
import { PiPluginCatalogRow } from "@/settings/PiPluginCatalogRow.js";
import { pageNumbers } from "@/settings/piPluginMarketFormat.js";

export const recommendedCopy = {
  "npm:@plannotator/pi-extension": {
    name: "@plannotator/pi-extension",
    tag: "settings.plugins.pi.recommended.tag.plan",
    description: "settings.plugins.pi.recommended.plannotator",
  },
  "https://github.com/Otherworldy/pi-processes-bash": {
    name: "pi-processes",
    tag: "settings.plugins.pi.recommended.tag.process",
    description: "settings.plugins.pi.recommended.processes",
  },
  "git:github.com/Otherworldy/pi-ask-me": {
    name: "pi-ask-me",
    tag: "settings.plugins.pi.recommended.tag.ask",
    description: "settings.plugins.pi.recommended.ask",
  },
} as const satisfies Record<
  RecommendedPiPluginSource,
  { name: string; tag: string; description: string }
>;

const kinds = ["extension", "skill", "theme", "prompt"] as const;
type CatalogKind = (typeof kinds)[number];
type CatalogSort = "downloads" | "recent" | "name";
type PluginRow = {
  id: string;
  detail: string;
  name: string;
  scope: string;
  kind: string;
};

export function PiPluginMarketView({
  pinned,
  plugins,
  scope,
  pending,
  missing,
  rows,
  catalog,
  catalogFrom,
  catalogTotal,
  catalogError,
  loading,
  kind,
  sort,
  currentPage,
  pageCount,
  onKind,
  onSort,
  onPage,
  onInstall,
}: {
  pinned: readonly { source: RecommendedPiPluginSource }[];
  plugins: readonly PluginRow[];
  scope: "user" | "project";
  pending: string | "all" | null;
  missing: readonly string[];
  rows: readonly {
    name: string;
    description: string;
    version: string;
    source: string;
    publishedAt?: string;
    publisher?: string;
    repository?: string;
    image?: string;
    kinds?: CatalogKind[];
  }[];
  catalog: unknown[] | null;
  catalogFrom: number;
  catalogTotal: number;
  catalogError: boolean;
  loading: boolean;
  kind: "all" | CatalogKind;
  sort: CatalogSort;
  currentPage: number;
  pageCount: number;
  onKind: (value: "all" | CatalogKind) => void;
  onSort: (value: CatalogSort) => void;
  onPage: (page: number) => void;
  onInstall: (sources: string[]) => void;
}) {
  const { intl } = useZCodeIntl();
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-end gap-2">
        {missing.length > 0 ? (
          <Button
            type="button"
            size="default"
            disabled={pending !== null}
            onClick={() => onInstall([...missing])}
          >
            {pending === "all" ? (
              <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
            ) : null}
            {pending === "all"
              ? intl.formatMessage({ id: "settings.plugins.pi.recommended.installing" })
              : intl.formatMessage({ id: "settings.plugins.pi.recommended.installAll" })}
          </Button>
        ) : null}
      </div>
      {pinned.length > 0 ? (
        <section className="space-y-3 rounded-xl border border-border/80 bg-surface/60 p-4">
          <div className="flex items-center gap-2">
            <Sparkles className="size-4 text-foreground-subtle" aria-hidden="true" />
            <div className="text-ui-base font-semibold text-foreground">
              {intl.formatMessage({ id: "settings.plugins.pi.market.featured" })}
            </div>
            <span className="rounded-full border border-border bg-surface px-2 py-0.5 text-ui-xs font-medium text-foreground-subtle">
              Featured
            </span>
          </div>
          <p className="text-ui-sm text-foreground-subtle">
            {intl.formatMessage({ id: "settings.plugins.pi.market.featuredHint" })}
          </p>
          <div
            data-testid="pi-plugin-recommended-list"
            className="flex flex-col gap-0.5 rounded-xl border border-border bg-card p-1"
          >
            {pinned.map((item) => {
              const copy = recommendedCopy[item.source];
              return (
                <PiRecommendedRow
                  key={item.source}
                  source={item.source}
                  name={copy.name}
                  description={copy.description}
                  tag={copy.tag}
                  installed={isRecommendedPiPluginInstalled(plugins, item.source, scope)}
                  busy={pending === "all" || pending === item.source}
                  pending={pending}
                  onInstall={(source) => onInstall([source])}
                />
              );
            })}
          </div>
        </section>
      ) : null}
      <section className="space-y-3 rounded-xl border border-border/80 bg-surface/50 p-4">
        <div className="text-ui-base font-medium text-foreground">
          {intl.formatMessage({ id: "settings.plugins.pi.market.all" })}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Select value={kind} onValueChange={(value) => onKind(value as "all" | CatalogKind)}>
            <SelectTrigger size="lg" variant="input" className="w-36">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">
                {intl.formatMessage({ id: "settings.plugins.pi.market.kind.all" })}
              </SelectItem>
              {kinds.map((item) => (
                <SelectItem key={item} value={item}>
                  {intl.formatMessage({ id: `settings.plugins.pi.market.kind.${item}` })}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={sort} onValueChange={(value) => onSort(value as CatalogSort)}>
            <SelectTrigger size="lg" variant="input" className="w-36">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {(["downloads", "recent", "name"] as const).map((item) => (
                <SelectItem key={item} value={item}>
                  {intl.formatMessage({ id: `settings.plugins.pi.market.sort.${item}` })}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {pinned.length === 0 && rows.length === 0 && !loading ? (
          <div className="text-ui-base text-foreground-subtle">
            {intl.formatMessage({
              id: catalogError
                ? "settings.plugins.pi.market.failed"
                : "settings.plugins.pi.market.empty",
            })}
          </div>
        ) : (
          <div
            data-testid="pi-plugin-catalog-list"
            className="flex max-h-[calc(100dvh-22rem)] flex-col gap-0.5 overflow-y-auto rounded-xl border border-border bg-card p-1"
          >
            {rows.map((item) => (
              <PiPluginCatalogRow
                key={item.source}
                busy={pending === item.source}
                installed={piPluginInstallSourceInstalled(plugins, item.source, scope)}
                item={item}
                pending={pending}
                onInstall={(source) => onInstall([source])}
              />
            ))}
          </div>
        )}
        {loading && catalog === null ? (
          <div className="text-ui-base text-foreground-subtle">
            {intl.formatMessage({ id: "settings.plugins.pi.market.loading" })}
          </div>
        ) : null}
        {catalogError && (pinned.length > 0 || rows.length > 0) ? (
          <div className="text-ui-base text-foreground-subtle">
            {intl.formatMessage({ id: "settings.plugins.pi.market.failed" })}
          </div>
        ) : null}
        <div className="flex flex-wrap items-center justify-center gap-3">
          {catalogTotal > PI_PLUGIN_CATALOG_PAGE_SIZE ? (
            <div className="flex flex-wrap items-center justify-center gap-1">
              <Button
                type="button"
                variant="outline"
                size="default"
                disabled={currentPage <= 1 || loading}
                onClick={() => onPage(Math.max(0, currentPage - 2))}
              >
                {intl.formatMessage({ id: "settings.plugins.pi.market.prev" })}
              </Button>
              {pageNumbers(currentPage, pageCount).map((number) => (
                <Button
                  key={number}
                  type="button"
                  variant={number === currentPage ? "default" : "ghost"}
                  size="default"
                  disabled={loading}
                  className="min-w-8"
                  onClick={() => onPage(number - 1)}
                >
                  {number}
                </Button>
              ))}
              <Button
                type="button"
                variant="outline"
                size="default"
                disabled={currentPage >= pageCount || loading}
                onClick={() => onPage(currentPage)}
              >
                {intl.formatMessage({ id: "settings.plugins.pi.market.next" })}
              </Button>
            </div>
          ) : null}
          <div className="font-mono text-ui-sm text-foreground-subtlest">
            {intl.formatMessage(
              { id: "settings.plugins.pi.market.range" },
              {
                from: catalogTotal === 0 ? 0 : catalogFrom + 1,
                to: Math.min(catalogFrom + PI_PLUGIN_CATALOG_PAGE_SIZE, catalogTotal),
                total: catalogTotal,
              },
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
