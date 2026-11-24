import { useEffect, useMemo, useState } from "react";
import { Check, Plus } from "lucide-react";
import type { ZCodePiProviderModelView } from "@picode/shared";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { Button } from "@/components/ui/button.js";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog.js";
import { Input } from "@/components/ui/input.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { Switch } from "@/components/ui/switch.js";
import { cn } from "@/components/lib/utils.js";
import { SettingsGroupCard, SettingsRow } from "@/settings/SettingsPageParts.js";
import { filterCatalogList } from "@/settings/modelCatalogFilters.js";
import { thoughtLevelLabelId } from "@/chat-input-toolbar/thoughtLevelOptions.js";

export const TITLE_SUMMARY_FOLLOW_VALUE = "__follow__";
export const COMPACTION_FOLLOW_VALUE = "__follow__";

export interface FlatModelEntry {
  providerId: string;
  providerName: string;
  providerApi: string;
  model: ZCodePiProviderModelView;
}

const CHIP_CLASS =
  "rounded-md bg-surface px-1.5 py-0.5 font-mono text-ui-sm text-foreground-subtle ring-1 ring-border";

function providerInitials(name: string): string {
  const words = name.split(/[\s_-]+/u).filter(Boolean);
  return words
    .slice(0, 2)
    .map((word) => word[0]?.toUpperCase() ?? "")
    .join("");
}

function ModelPickerDialog({
  open,
  onOpenChange,
  entries,
  value,
  busy,
  onSelect,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  entries: readonly FlatModelEntry[];
  value: string;
  busy: boolean;
  onSelect: (value: string) => void;
}) {
  const { intl } = useZCodeIntl();
  const [query, setQuery] = useState("");
  useEffect(() => {
    if (!open) setQuery("");
  }, [open]);
  const filtered = useMemo(
    () =>
      filterCatalogList(entries, query, (entry) => [
        entry.providerName,
        entry.model.id,
        entry.model.api,
        entry.providerApi,
      ]),
    [entries, query],
  );
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[min(620px,85vh)] w-full max-w-[520px] gap-3">
        <div>
          <DialogTitle className="text-ui-lg font-medium">
            {intl.formatMessage({ id: "settings.modelProvider.pi.chooseModel" })}
          </DialogTitle>
          <p className="mt-1 text-ui-sm text-foreground-subtle">
            {intl.formatMessage({ id: "settings.modelProvider.pi.chooseModelDesc" })}
          </p>
        </div>
        <Input
          size="lg"
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={intl.formatMessage({ id: "settings.modelProvider.pi.searchModels" })}
          aria-label={intl.formatMessage({ id: "settings.modelProvider.pi.searchModels" })}
        />
        {filtered.length === 0 ? (
          <p className="text-ui-base text-foreground-subtle">
            {intl.formatMessage({ id: "settings.modelProvider.pi.noModelSearchResults" })}
          </p>
        ) : (
          <div className="-mx-1 max-h-[min(420px,56vh)] overflow-y-auto px-1">
            {filtered.map((entry) => {
              const id = `${entry.providerId}/${entry.model.id}`;
              const active = id === value;
              return (
                <button
                  key={id}
                  type="button"
                  disabled={busy}
                  data-testid={`pi-model-option-${id}`}
                  className={cn(
                    "flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left transition-colors hover:bg-hover disabled:opacity-50",
                    active && "bg-selected",
                  )}
                  onClick={() => onSelect(id)}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-ui-base font-medium">
                      {entry.model.id}
                    </span>
                    <span className="block truncate text-ui-sm text-foreground-subtle">
                      {entry.providerName} · {entry.model.api || entry.providerApi}
                      {entry.model.contextWindow ? ` · ${entry.model.contextWindow}` : ""}
                    </span>
                  </span>
                  {active ? <Check className="size-4 text-foreground-subtle" /> : null}
                </button>
              );
            })}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function DefaultModelCatalogTab({
  loading,
  hasView,
  allModels,
  currentDefault,
  defaultValue,
  defaultThought,
  titleSummaryEnabled,
  titleSummaryValue,
  compactionValue,
  busy,
  onCompactionModelChange,
  onDefaultModelChange,
  onDefaultThoughtChange,
  onTitleSummaryEnabledChange,
  onTitleSummaryModelChange,
  onAddProvider,
}: {
  loading: boolean;
  hasView: boolean;
  allModels: readonly FlatModelEntry[];
  currentDefault: FlatModelEntry | null;
  defaultValue: string;
  defaultThought?: string;
  titleSummaryEnabled: boolean;
  titleSummaryValue: string;
  compactionValue: string;
  busy: boolean;
  onCompactionModelChange: (value: string) => void;
  onDefaultModelChange: (value: string) => void;
  onDefaultThoughtChange: (thought: string) => void;
  onTitleSummaryEnabledChange: (enabled: boolean) => void;
  onTitleSummaryModelChange: (value: string) => void;
  onAddProvider: () => void;
}) {
  const { intl } = useZCodeIntl();
  const [pickerOpen, setPickerOpen] = useState(false);

  if (loading && !hasView) {
    return (
      <p className="text-ui-base text-foreground-subtle">
        {intl.formatMessage({ id: "settings.modelProvider.pi.loading" })}
      </p>
    );
  }

  // 目录缺项只能派生回退，不能把已保存的独立配置伪装成「跟随」。
  const compactionUnavailable =
    compactionValue !== COMPACTION_FOLLOW_VALUE &&
    !allModels.some(({ providerId, model }) => `${providerId}/${model.id}` === compactionValue);
  const thinkingLevels = currentDefault?.model.thinkingLevels ?? [];
  const activeThought =
    defaultThought && thinkingLevels.includes(defaultThought) ? defaultThought : thinkingLevels[0];

  const auxiliarySettings = (
    <SettingsGroupCard>
      <SettingsRow
        label={intl.formatMessage({ id: "settings.modelProvider.pi.titleSummary" })}
        description={intl.formatMessage({ id: "settings.modelProvider.pi.titleSummaryDesc" })}
        control={
          <Switch
            aria-label={intl.formatMessage({ id: "settings.modelProvider.pi.titleSummary" })}
            checked={titleSummaryEnabled}
            onCheckedChange={onTitleSummaryEnabledChange}
          />
        }
      />
      <SettingsRow
        label={intl.formatMessage({ id: "settings.modelProvider.pi.titleSummaryModel" })}
        description={intl.formatMessage({ id: "settings.modelProvider.pi.titleSummaryModelDesc" })}
        controlLayout="wide"
        control={
          <Select
            value={titleSummaryValue}
            onValueChange={onTitleSummaryModelChange}
            disabled={!titleSummaryEnabled}
          >
            <SelectTrigger size="lg" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={TITLE_SUMMARY_FOLLOW_VALUE}>
                {intl.formatMessage({ id: "settings.modelProvider.pi.titleSummaryFollow" })}
              </SelectItem>
              {allModels.map(({ providerId, providerName, model }) => (
                <SelectItem key={`${providerId}/${model.id}`} value={`${providerId}/${model.id}`}>
                  {providerName}/{model.id}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        }
      />
      <SettingsRow
        label={intl.formatMessage({ id: "settings.modelProvider.pi.compactionModel" })}
        description={intl.formatMessage({ id: "settings.modelProvider.pi.compactionModelDesc" })}
        controlLayout="wide"
        control={
          <Select value={compactionValue} onValueChange={onCompactionModelChange} disabled={busy}>
            <SelectTrigger
              size="lg"
              className="w-full min-w-0 [&_[data-slot=select-value]]:min-w-0 [&_[data-slot=select-value]]:truncate"
              aria-label={intl.formatMessage({ id: "settings.modelProvider.pi.compactionModel" })}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper" className="max-w-(--radix-select-trigger-width)">
              <SelectItem value={COMPACTION_FOLLOW_VALUE}>
                {intl.formatMessage({ id: "settings.modelProvider.pi.compactionFollow" })}
              </SelectItem>
              {compactionUnavailable ? (
                <SelectItem
                  value={compactionValue}
                  disabled
                  className="whitespace-normal break-all"
                >
                  {intl.formatMessage(
                    { id: "settings.modelProvider.pi.compactionUnavailable" },
                    { model: compactionValue },
                  )}
                </SelectItem>
              ) : null}
              {allModels.map(({ providerId, providerName, model }) => (
                <SelectItem
                  key={`${providerId}/${model.id}`}
                  value={`${providerId}/${model.id}`}
                  className="whitespace-normal break-all"
                >
                  {providerName}/{model.id}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        }
      />
    </SettingsGroupCard>
  );

  if (allModels.length === 0) {
    return (
      <div className="space-y-5">
        <SettingsGroupCard>
          <div className="flex flex-col items-center justify-center p-8 text-center">
            <p className="text-ui-base text-foreground-subtle">
              {intl.formatMessage({ id: "settings.modelProvider.pi.noModelsConfigured" })}
            </p>
            <Button type="button" className="mt-4 gap-1.5" size="lg" onClick={onAddProvider}>
              <Plus className="size-4" />
              {intl.formatMessage({ id: "settings.modelProvider.pi.goToAddProvider" })}
            </Button>
          </div>
        </SettingsGroupCard>
        {auxiliarySettings}
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <SettingsGroupCard>
        {currentDefault ? (
          <div className="flex flex-wrap items-center gap-4 px-4 py-4">
            <div className="grid size-10 shrink-0 place-items-center rounded-lg border border-border bg-surface text-ui-base font-semibold text-foreground-subtle">
              {providerInitials(currentDefault.providerName)}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="truncate text-ui-lg font-semibold">{currentDefault.model.id}</span>
                <span className={CHIP_CLASS}>
                  {currentDefault.model.api || currentDefault.providerApi}
                </span>
                {currentDefault.model.contextWindow ? (
                  <span className="rounded-md bg-surface px-1.5 py-0.5 text-ui-sm text-foreground-subtle ring-1 ring-border">
                    {intl.formatMessage({ id: "settings.modelProvider.contextWindow" })}:{" "}
                    {currentDefault.model.contextWindow}
                  </span>
                ) : null}
                {currentDefault.model.input.includes("image") ? (
                  <span className="rounded-md bg-surface px-1.5 py-0.5 text-ui-sm text-foreground-subtle ring-1 ring-border">
                    {intl.formatMessage({ id: "settings.modelProvider.pi.vision" })}
                  </span>
                ) : null}
              </div>
              <div className="mt-1 truncate text-ui-sm text-foreground-subtle">
                {currentDefault.providerName}
                {currentDefault.model.name && currentDefault.model.name !== currentDefault.model.id
                  ? ` · ${currentDefault.model.name}`
                  : ""}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {thinkingLevels.length > 0 && (
                <div
                  role="group"
                  aria-label={intl.formatMessage({
                    id: "settings.modelProvider.pi.defaultThought",
                  })}
                  className="flex items-center gap-0.5 rounded-lg bg-surface p-0.5"
                >
                  {thinkingLevels.map((level) => (
                    <button
                      key={level}
                      type="button"
                      aria-pressed={level === activeThought}
                      disabled={busy}
                      data-testid={`pi-thought-${level}`}
                      onClick={() => onDefaultThoughtChange(level)}
                      className={cn(
                        "h-7 rounded-md px-2 text-ui-sm text-foreground-subtle transition-colors hover:text-foreground disabled:opacity-50",
                        level === activeThought &&
                          "bg-card font-semibold text-foreground shadow-xs",
                      )}
                    >
                      {(() => {
                        const labelId = thoughtLevelLabelId(level);
                        return labelId ? intl.formatMessage({ id: labelId }) : level;
                      })()}
                    </button>
                  ))}
                </div>
              )}
              <Button
                type="button"
                variant="outline"
                size="lg"
                onClick={() => setPickerOpen(true)}
                data-testid="pi-default-model-change"
              >
                {intl.formatMessage({ id: "settings.modelProvider.pi.changeModel" })}
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center gap-3 p-8 text-center">
            <p className="text-ui-base text-foreground-subtle">
              {intl.formatMessage({ id: "settings.modelProvider.pi.defaultModelMissing" })}
            </p>
            <Button
              type="button"
              size="lg"
              onClick={() => setPickerOpen(true)}
              data-testid="pi-default-model-change"
            >
              {intl.formatMessage({ id: "settings.modelProvider.pi.changeModel" })}
            </Button>
          </div>
        )}
      </SettingsGroupCard>

      {auxiliarySettings}

      <ModelPickerDialog
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        entries={allModels}
        value={defaultValue}
        busy={busy}
        onSelect={(value) => {
          setPickerOpen(false);
          onDefaultModelChange(value);
        }}
      />
    </div>
  );
}
