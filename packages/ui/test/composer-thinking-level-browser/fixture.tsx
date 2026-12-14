import { useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { useModelSelectionServiceView } from "@/hooks/useModelSelectionView.js";
import { composerCatalogSelection } from "@/v4/composer/draftModelRepair.js";
import type { IModelSelectionService, ModelSelectionView } from "@picode/services";
import { TabStoreProvider } from "@/store/TabStoreProvider.js";
import { useZCodeIntl, ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { decodeCustomModelValue } from "@/lib/picodeCustomModelValue.js";
import { V4ComposerModelControls } from "@/v4/composer/V4ComposerToolbar.js";
import {
  resolveV4ComposerConfigPickerState,
  type V4ComposerConfigPicker,
} from "@/v4/composer/configPickerState.js";

// Only host ports are replaced. The toolbar, catalog projection, shortcuts, popovers and CSS are real.
let finishRecovery: (() => void) | undefined;
export const useToolbarConfigOptions = () => ({ error: "fixture: config unavailable" });
export const useProviderSettingsView = () => ({ state: { status: "unavailable" } });
export const useSettings = () => ({ settings: null });
export const useCodingPlanEntitlements = () => ({
  entitlements: {},
  enabledStartPlanProviderIds: [],
});
export const useUsageEntitlement = () => ({ snapshot: null });
export const useEnterpriseCodingPlanProducts = () => ({ snapshot: null });
export const useCodingPlanUpgradeDialog = () => ({ openCodingPlanUpgrade: () => {} });
export const useOptionalCodingPlanUpgradeDialog = () => null;

const initial = {
  workspace: "workspace-a",
  session: "session-a",
  providerId: "fixture",
  model: "model-a",
  thought: "high",
  levels: ["low", "medium", "high", "xhigh"],
  preferred: {
    providerId: "fixture",
    modelId: "model-a",
    options: { reasoningLevel: "medium", pluginConfiguration: undefined as string | undefined },
  },
  disabled: false,
  supportsFastMode: false,
  fastMode: false,
  fastModeRejected: false,
};
const calls: { value: string; model: string; session: string; workspace: string }[] = [];

const fastRequests: boolean[] = [];
const modelRequests: string[] = [];

const catalog = {
  getView: async () => ({ revision: 1, providers: [] }),
  onDidChange: () => ({ dispose() {} }),
} as unknown as IModelSelectionService;

function Fixture() {
  const { setLocale } = useZCodeIntl();
  const [state, setState] = useState(initial);
  const [picker, setPicker] = useState<V4ComposerConfigPicker | null>(null);
  Object.assign(window, {
    sliderFixture: {
      setLocale,
      calls,
      modelRequests,
      fastRequests,
      finishRecovery: () => finishRecovery?.(),
      patch: (next: Partial<typeof state>) =>
        flushSync(() => setState((old) => ({ ...old, ...next }))),
    },
  });
  const selection = {
    providerId: state.providerId,
    modelId: state.model,
    options: { reasoningLevel: state.thought, fastMode: state.fastMode },
  };
  const { state: read } = useModelSelectionServiceView(catalog, true, "remote-waiting", {
    selection: composerCatalogSelection(selection),
  });
  const view = {
    revision: 1,
    preferredSelection: state.preferred,
    providers: [
      { providerId: "fixture", providerName: "Fixture" },
      { providerId: "magpie", providerName: "magpie" },
      { providerId: "account:zai-individual-coding-plan", providerName: "Z.ai Coding Plan" },
    ].map((provider) => ({
      ...provider,
      config: {
        api: { type: "anthropic-messages" },
        access: { type: "api-key", apiKey: "fixture" },
      },
      models: [
        "model-a",
        "model-b",
        "lab/shared-model-with-a-long-name-for-mobile",
        "codex-aeon/gpt-6.2-astra",
      ].map((modelId) => ({
        modelId,
        config: {
          supportsFastMode:
            provider.providerId === "fixture" && modelId === "model-a" && state.supportsFastMode,
          optionSpecs: {
            reasoningLevel: {
              values: modelId === "model-b" ? ["Quick", "Deliberate"] : state.levels,
            },
          },
        },
      })),
    })),
  } as ModelSelectionView;
  return (
    <main className="fixed inset-x-4 bottom-4 flex flex-col items-start gap-2">
      <textarea aria-label="Draft" data-testid="v4-composer-input" />
      <div className="flex gap-1">
        <V4ComposerModelControls
          workspacePath="/project"
          workspaceIdentity={state.workspace}
          sessionId={state.session}
          phase={null}
          usage={null}
          disabled={state.disabled}
          modelSelectionView={view}
          modelSelectionState={read.status === "ready" ? { status: "ready", view } : read}
          draftConfig={{
            fastModeRejected: state.fastModeRejected,
            modelSelection: selection,
          }}
          activeConfigPicker={picker}
          onConfigPickerOpenChange={(kind, open) =>
            setPicker((old) => resolveV4ComposerConfigPickerState(old, kind, open))
          }
          onRecoverCustomModelSelection={(value) => {
            const model = decodeCustomModelValue(value)?.modelName;
            if (!model) throw Error("Expected a fixture model");
            modelRequests.push(model);
            return new Promise<void>((resolve) => {
              finishRecovery = () => {
                setState((old) => ({ ...old, model, thought: "" }));
                resolve();
              };
            });
          }}
          onSelectModel={(_, model) => {
            modelRequests.push(model);
            setState((old) => ({ ...old, model, thought: "" }));
          }}
          onSelectFastMode={(fastMode) => {
            fastRequests.push(fastMode);
            setState((old) => ({ ...old, fastMode }));
          }}
          onSelectThought={(value, { model }) => {
            calls.push({ value, model, session: state.session, workspace: state.workspace });
            setState((old) => ({ ...old, thought: value }));
          }}
          onSwitchMode={() => {}}
        />
      </div>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <ZCodeIntlProvider initialLocale="zh-CN">
    <TooltipProvider>
      <TabStoreProvider>
        <Fixture />
      </TabStoreProvider>
    </TooltipProvider>
  </ZCodeIntlProvider>,
);
