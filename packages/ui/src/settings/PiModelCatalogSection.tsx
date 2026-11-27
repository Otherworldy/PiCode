import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  ZCodePiModelsMutateParams,
  ZCodePiModelsMutateResult,
  ZCodePiProviderAuthStatus,
} from "@picode/shared";
import { useOptionalServices } from "@/hooks/useServices.js";
import { useZCodeSessionService } from "@/hooks/usePiCodeSessionService.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { toast } from "@/components/ui/toast.js";
import { logger } from "@/logger.js";
import { SettingsSegmentedTabs } from "@/settings/SettingsSegmentedTabs.js";
import {
  DefaultModelCatalogTab,
  TITLE_SUMMARY_FOLLOW_VALUE,
  COMPACTION_FOLLOW_VALUE,
  type FlatModelEntry,
} from "@/settings/DefaultModelCatalogTab.js";
import { PiProviderAuthSection } from "@/settings/PiProviderAuthSection.js";
import { ProviderCatalogList } from "@/settings/ProviderCatalogList.js";
import { ProviderSetupDialog } from "@/settings/ProviderSetupDialog.js";
import {
  filterCatalogList,
  projectCatalogProviders,
  type CatalogProvider,
} from "@/settings/modelCatalogFilters.js";
import { emptyProviderDraft, type ProviderDraft } from "@/settings/provider-draft.js";

type CatalogView = ZCodePiModelsMutateResult;
type ModelSectionTab = "defaultModel" | "providers";

function providerDraft(provider: CatalogProvider): ProviderDraft {
  return {
    existing: true,
    id: provider.id,
    name: provider.name,
    baseUrl: provider.baseUrl,
    api: provider.api,
    apiKey: provider.apiKey ?? "",
    models: provider.models.map((model) => ({ ...model })),
  };
}

export function PiModelCatalogSection({
  workspacePath,
  workspaceIdentity,
  showProviderAuth,
}: {
  workspacePath: string;
  workspaceIdentity?: string;
  showProviderAuth?: boolean;
}) {
  const { intl } = useZCodeIntl();
  const session = useZCodeSessionService();
  const modelSelectionService = useOptionalServices()?.modelSelectionService ?? null;
  const [view, setView] = useState<CatalogView | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [activeTab, setActiveTab] = useState<ModelSectionTab>("defaultModel");
  const [editing, setEditing] = useState<ProviderDraft | null>(null);
  const [providerQuery, setProviderQuery] = useState("");
  const [catalogSyncRevision, setCatalogSyncRevision] = useState(0);
  const [authProviders, setAuthProviders] = useState<readonly ZCodePiProviderAuthStatus[] | null>(
    null,
  );
  const workspace = useMemo(
    () => ({
      workspacePath,
      ...(workspaceIdentity ? { workspaceIdentity } : {}),
    }),
    [workspaceIdentity, workspacePath],
  );

  const catalogRequest = useRef({ revision: 0 });
  const load = useCallback(
    async (background = false) => {
      if (showProviderAuth && !workspace.workspacePath) return;
      const scope = catalogRequest.current;
      const revision = ++scope.revision;
      const isCurrent = () => catalogRequest.current === scope && scope.revision === revision;
      if (!background) setLoading(true);
      try {
        const next = await session.mutatePiModels({ ...workspace, action: "get" });
        if (isCurrent()) setView(next);
      } catch (error) {
        if (!isCurrent()) return;
        logger.warn("[pi-model-catalog] load failed", { error });
        if (!background) toast(intl.formatMessage({ id: "settings.modelProvider.pi.loadFailed" }));
      } finally {
        if (isCurrent()) setLoading(false);
      }
    },
    [intl, session, showProviderAuth, workspace],
  );

  useEffect(() => {
    void load();
    return () => {
      catalogRequest.current = { revision: 0 };
    };
  }, [load]);

  useEffect(() => {
    if (!showProviderAuth || !workspacePath || busy) return;
    const onFocus = () => {
      void load(true);
      setCatalogSyncRevision((revision) => revision + 1);
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [busy, load, showProviderAuth, workspacePath]);

  useEffect(() => {
    if (!modelSelectionService) return;
    const subscription = modelSelectionService.onDidChange(() => {
      if (busy) return;
      void load(true);
      setCatalogSyncRevision((revision) => revision + 1);
    });
    return () => subscription.dispose();
  }, [busy, load, modelSelectionService]);

  const mutate = useCallback(
    async (params: ZCodePiModelsMutateParams) => {
      const scope = catalogRequest.current;
      setBusy(true);
      try {
        const next = await session.mutatePiModels({ ...workspace, ...params });
        if (catalogRequest.current === scope && params.action !== "discover") {
          // 设置写入返回更新后的目录，较早的后台读取不能覆盖它。
          ++scope.revision;
          setView(next);
          setLoading(false);
        }
        return next;
      } catch (error) {
        logger.warn("[pi-model-catalog] mutate failed", { error });
        if (params.action !== "discover") {
          toast(intl.formatMessage({ id: "settings.modelProvider.pi.saveFailed" }));
        }
        throw error;
      } finally {
        setBusy(false);
      }
    },
    [intl, session, workspace],
  );

  const testProvider = async (provider: CatalogProvider) => {
    try {
      const next = await mutate({
        action: "discover",
        providerId: provider.id,
        provider: { id: provider.id, baseUrl: provider.baseUrl, api: provider.api, models: [] },
      });
      toast(
        intl.formatMessage(
          { id: "settings.modelProvider.pi.discoverOk" },
          { count: next.discovered?.length ?? 0 },
        ),
      );
    } catch {
      toast(intl.formatMessage({ id: "settings.modelProvider.pi.discoverFailed" }));
    }
  };

  const allModels: FlatModelEntry[] = useMemo(() => {
    if (!view) return [];
    return projectCatalogProviders(view.providers, view.availableModels ?? []).flatMap((provider) =>
      provider.models.map((model) => ({
        providerId: provider.id,
        providerName: provider.name,
        providerApi: provider.api,
        model,
      })),
    );
  }, [view]);

  const currentDefault = useMemo(
    () =>
      allModels.find(
        (entry) =>
          entry.providerId === view?.defaultProvider && entry.model.id === view?.defaultModel,
      ) ?? null,
    [allModels, view?.defaultModel, view?.defaultProvider],
  );

  const defaultValue =
    view?.defaultProvider && view.defaultModel
      ? `${view.defaultProvider}/${view.defaultModel}`
      : "";

  const handleDefaultModelChange = (value: string) => {
    const slash = value.indexOf("/");
    if (slash <= 0) return;
    const nextProviderId = value.slice(0, slash);
    const nextModelId = value.slice(slash + 1);
    const nextCandidate = allModels.find(
      (entry) => entry.providerId === nextProviderId && entry.model.id === nextModelId,
    );
    const nextThought = nextCandidate?.model.thinkingLevels.includes(view?.defaultThought ?? "")
      ? view?.defaultThought
      : (nextCandidate?.model.thinkingLevels[0] ?? undefined);
    void mutate({
      action: "setDefault",
      defaultProvider: nextProviderId,
      defaultModel: nextModelId,
      ...(nextThought !== undefined ? { defaultThought: nextThought } : {}),
    });
  };

  const handleDefaultThoughtChange = (thought: string) => {
    if (!view?.defaultProvider || !view?.defaultModel) return;
    void mutate({
      action: "setDefault",
      defaultProvider: view.defaultProvider,
      defaultModel: view.defaultModel,
      defaultThought: thought,
    });
  };

  const titleSummaryValue =
    view?.titleSummaryProvider &&
    view.titleSummaryModel &&
    allModels.some(
      (entry) =>
        entry.providerId === view.titleSummaryProvider && entry.model.id === view.titleSummaryModel,
    )
      ? `${view.titleSummaryProvider}/${view.titleSummaryModel}`
      : TITLE_SUMMARY_FOLLOW_VALUE;

  const compactionValue =
    view?.compactionProvider && view.compactionModel
      ? `${view.compactionProvider}/${view.compactionModel}`
      : COMPACTION_FOLLOW_VALUE;

  const handleCompactionModelChange = (value: string) => {
    const slash = value.indexOf("/");
    if (value !== COMPACTION_FOLLOW_VALUE && slash <= 0) return;
    void mutate({
      action: "setDefault",
      compactionProvider: value === COMPACTION_FOLLOW_VALUE ? "" : value.slice(0, slash),
      compactionModel: value === COMPACTION_FOLLOW_VALUE ? "" : value.slice(slash + 1),
    }).catch(() => {});
  };

  const handleTitleSummaryEnabledChange = (enabled: boolean) => {
    void mutate({ action: "setDefault", titleSummaryEnabled: enabled });
  };

  const handleTitleSummaryModelChange = (value: string) => {
    if (value === TITLE_SUMMARY_FOLLOW_VALUE) {
      void mutate({
        action: "setDefault",
        titleSummaryProvider: "",
        titleSummaryModel: "",
      });
      return;
    }
    const slash = value.indexOf("/");
    if (slash <= 0) return;
    void mutate({
      action: "setDefault",
      titleSummaryProvider: value.slice(0, slash),
      titleSummaryModel: value.slice(slash + 1),
    });
  };

  const visibleProviders = useMemo(() => {
    const providers = projectCatalogProviders(view?.providers ?? [], view?.availableModels ?? []);
    return filterCatalogList(providers, providerQuery, (provider) => [
      provider.name,
      provider.id,
      provider.api,
      provider.baseUrl,
      ...provider.models.map((model) => model.id),
    ]);
  }, [providerQuery, view]);

  // 汇总只呈现已知事实：目录未就绪或认证状态未回读时不显示该数字。
  const summary = [
    {
      key: "models",
      label: intl.formatMessage({ id: "settings.modelProvider.pi.summaryModels" }),
      value: view ? allModels.length : null,
    },
    {
      key: "providers",
      label: intl.formatMessage({ id: "settings.modelProvider.pi.summaryProviders" }),
      value: view ? view.providers.length : null,
    },
    {
      key: "oauth",
      label: intl.formatMessage({ id: "settings.modelProvider.pi.summaryOauth" }),
      value: authProviders
        ? authProviders.filter((provider) => provider.storedCredential === "oauth").length
        : null,
    },
  ].filter((item): item is { key: string; label: string; value: number } => item.value !== null);

  return (
    <div className="space-y-5">
      {summary.length > 0 && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {summary.map(({ key, label, value }) => (
            <div key={key} className="rounded-xl border border-border bg-card px-4 py-3">
              <div className="text-ui-xl font-semibold text-foreground">{value}</div>
              <div className="text-ui-sm text-foreground-subtle">{label}</div>
            </div>
          ))}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 pb-1">
        <SettingsSegmentedTabs
          value={activeTab}
          onValueChange={setActiveTab}
          items={[
            {
              value: "defaultModel",
              label: intl.formatMessage({ id: "settings.modelProvider.pi.tabDefaultModel" }),
            },
            {
              value: "providers",
              label: intl.formatMessage({ id: "settings.modelProvider.pi.tabProviders" }),
            },
          ]}
        />
      </div>

      {activeTab === "defaultModel" ? (
        <DefaultModelCatalogTab
          loading={loading}
          hasView={view !== null}
          allModels={allModels}
          currentDefault={currentDefault}
          defaultValue={defaultValue}
          defaultThought={view?.defaultThought}
          titleSummaryEnabled={view?.titleSummaryEnabled !== false}
          titleSummaryValue={titleSummaryValue}
          compactionValue={compactionValue}
          busy={busy}
          onCompactionModelChange={handleCompactionModelChange}
          onDefaultModelChange={handleDefaultModelChange}
          onDefaultThoughtChange={handleDefaultThoughtChange}
          onTitleSummaryEnabledChange={handleTitleSummaryEnabledChange}
          onTitleSummaryModelChange={handleTitleSummaryModelChange}
          onAddProvider={() => {
            setActiveTab("providers");
            setEditing(emptyProviderDraft());
          }}
        />
      ) : (
        <ProviderCatalogList
          providers={visibleProviders}
          totalCount={
            view ? projectCatalogProviders(view.providers, view.availableModels ?? []).length : 0
          }
          loading={loading && !view}
          busy={busy}
          defaultProviderId={view?.defaultProvider}
          query={providerQuery}
          onQueryChange={setProviderQuery}
          onAdd={() => setEditing(emptyProviderDraft())}
          toolbarAction={
            showProviderAuth && workspacePath ? (
              <PiProviderAuthSection
                workspacePath={workspacePath}
                workspaceIdentity={workspaceIdentity}
                refreshCatalog={load}
                catalogSyncRevision={catalogSyncRevision}
                onProvidersLoaded={setAuthProviders}
              />
            ) : null
          }
          onSetDefault={(provider) =>
            void mutate({
              action: "setDefault",
              defaultProvider: provider.id,
              defaultModel: provider.models[0]!.id,
            })
          }
          onEdit={(provider) => setEditing(providerDraft(provider))}
          onTest={(provider) => void testProvider(provider)}
          onDelete={(provider) => void mutate({ action: "delete", providerId: provider.id })}
        />
      )}

      <ProviderSetupDialog
        busy={busy}
        draft={editing}
        existingIds={view?.providers.map((provider) => provider.id) ?? []}
        mutate={mutate}
        onClose={() => setEditing(null)}
        onChange={setEditing}
      />
    </div>
  );
}
