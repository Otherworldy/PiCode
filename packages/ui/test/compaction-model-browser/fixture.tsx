import { useState } from "react";
import { createRoot } from "react-dom/client";
import {
  zcodePiModelsMutateParamsSchema,
  zcodePiModelsMutateResultSchema,
  type ZCodePiModelsMutateParams,
} from "@picode/shared";
import { PlatformProvider } from "@/hooks/usePlatform.js";
import { ServiceProvider } from "@/hooks/useServices.js";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { PiModelCatalogSection } from "@/settings/PiModelCatalogSection.js";
import { V4ComposerModelControls } from "@/v4/composer/V4ComposerToolbar.js";
import { sessionUsageStateSchema } from "@picode/shared/picode-protocol-v4";
import { TabStoreProvider } from "@/store/TabStoreProvider.js";

type CompactModel = { providerId: string; modelId: string; source: "session" | "configured" };
const sessionModel: CompactModel = {
  providerId: "session",
  modelId: "committed",
  source: "session",
};
const configuredId = `vendor/${"long-model-name-".repeat(8)}summary`;
const scenario = {
  requests: [] as ZCodePiModelsMutateParams[],
  configuredId,
  project: (_model: CompactModel | undefined) => {},
  stale: (_empty: boolean) => {},
  changeDraft: () => {},
  failNext: false,
};
(window as typeof window & { compactionScenario: typeof scenario }).compactionScenario = scenario;
let catalog = zcodePiModelsMutateResultSchema.parse({
  providers: [
    {
      id: "test",
      name: "Test",
      baseUrl: "https://example.invalid",
      api: "openai-completions",
      hasApiKey: true,
      models: [
        {
          id: configuredId,
          name: configuredId,
          contextWindow: 100000,
          maxTokens: 4096,
          reasoning: false,
          input: ["text"],
          thinkingLevels: [],
        },
      ],
    },
  ],
});
let project: typeof scenario.project = () => {};
const session = {
  async mutatePiModels(input: ZCodePiModelsMutateParams) {
    const { workspacePath, workspaceIdentity, ...wireParams } =
      input as ZCodePiModelsMutateParams & { workspacePath: string; workspaceIdentity: string };
    const params = zcodePiModelsMutateParamsSchema.parse(wireParams);
    scenario.requests.push({
      ...params,
      workspacePath,
      workspaceIdentity,
    } as ZCodePiModelsMutateParams);
    if (scenario.failNext) {
      scenario.failNext = false;
      throw new Error("Fixture save rejected");
    }
    if (params.action === "setDefault") {
      catalog = zcodePiModelsMutateResultSchema.parse({
        ...catalog,
        compactionProvider: params.compactionProvider || undefined,
        compactionModel: params.compactionModel || undefined,
      });
      // Host fixture publishes independently of contextWindow and any Composer draft.
      project(
        params.compactionProvider && params.compactionModel
          ? {
              providerId: params.compactionProvider,
              modelId: params.compactionModel,
              source: "configured",
            }
          : sessionModel,
      );
    }
    return catalog;
  },
};
export const useZCodeSessionService = () => session;
export const ProviderSetupDialog = () => null;
const ready = async () => {};
export const useToolbarConfigOptions = () => ({ error: null });
export const useProviderSettingsView = () => ({ state: { status: "unavailable" } });
export const useSettings = () => ({ settings: null });
export const useCodingPlanEntitlements = () => ({
  entitlements: {},
  enabledStartPlanProviderIds: [],
  refresh: ready,
});
export const useUsageEntitlement = () => ({
  snapshot: null,
  loading: false,
  error: null,
  refresh: ready,
});
export const useEnterpriseCodingPlanProducts = () => ({ snapshot: null });
export const useCodingPlanUpgradeDialog = () => ({ openCodingPlanUpgrade: () => {} });
export const useOptionalCodingPlanUpgradeDialog = () => null;
export const getNextConfigSelectValue = () => null;
export const useToolbarShortcutBindings = () => {};
export const useShortcutCommandLabel = () => "";
export const CodeBlock = () => null;
const services: any = { settingService: { get: async () => ({}) }, zcodeAgentService: {} };
const platform: any = { onSettingsChanged: () => () => {} };

function Fixture() {
  const [model, setModel] = useState<CompactModel | undefined>(sessionModel);
  const [draftModel, setDraftModel] = useState("unsubmitted");
  scenario.changeDraft = () => setDraftModel("another-draft");
  const [version, setVersion] = useState(0);
  scenario.project = project = setModel;
  scenario.stale = (empty) => {
    catalog = {
      ...catalog,
      compactionProvider: "removed",
      compactionModel: "stored/model",
      providers: empty ? [] : catalog.providers,
    };
    setVersion((value) => value + 1);
    setModel(sessionModel);
  };
  return (
    <main className="p-4 space-y-4">
      <PiModelCatalogSection
        key={version}
        workspacePath="/workspace"
        workspaceIdentity="remote:fixture"
      />
      <div className="fixed bottom-4 left-4">
        <V4ComposerModelControls
          workspacePath="/workspace"
          sessionId="session"
          phase={null}
          draftConfig={{ modelSelection: { providerId: "draft", modelId: draftModel } }}
          usage={sessionUsageStateSchema.parse({
            compactionModel: model,
            contextWindow: null,
            cumulative: {
              inputTokens: 0,
              outputTokens: 0,
              cacheReadTokens: 0,
              cacheWriteTokens: 0,
            },
          })}
          disabled={false}
          activeConfigPicker={null}
          onConfigPickerOpenChange={() => {}}
          onSelectModel={() => {}}
          onSelectThought={() => {}}
          onSwitchMode={() => {}}
        />
      </div>
    </main>
  );
}
createRoot(document.getElementById("root")!).render(
  <ServiceProvider services={services}>
    <PlatformProvider platform={platform}>
      <ZCodeIntlProvider
        initialLocale={
          new URLSearchParams(location.search).get("locale") === "zh-CN" ? "zh-CN" : "en-US"
        }
      >
        <TooltipProvider>
          <TabStoreProvider>
            <Fixture />
          </TabStoreProvider>
        </TooltipProvider>
      </ZCodeIntlProvider>
    </PlatformProvider>
  </ServiceProvider>,
);
