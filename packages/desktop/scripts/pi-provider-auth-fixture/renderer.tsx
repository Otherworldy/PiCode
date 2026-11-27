import { createRoot } from "react-dom/client";
import { Emitter } from "@picode/rpc";
import type {
  IModelSelectionService,
  IServiceAccessor,
  IZCodeAgentService,
  IZCodeSessionService,
  ModelSelectionView,
} from "@picode/services";
import type {
  IPlatformService,
  ZCodePiModelsMutateParams,
  ZCodePiModelsMutateResult,
  ZCodePiProviderAuthViewEvent,
} from "@picode/shared";
import { PlatformProvider } from "@/hooks/usePlatform.js";
import { ServiceProvider } from "@/hooks/useServices.js";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import { PiModelCatalogSection } from "@/settings/PiModelCatalogSection.js";

const root = document.querySelector("#root")!;
const workspace = { workspacePath: "/fixture", workspaceKey: "/fixture" };
const events = new Emitter<ZCodePiProviderAuthViewEvent>();
const modelSelectionChanged = new Emitter<ModelSelectionView>();
let connected = false;
let refreshes = 0;
let modelId = "fixture-model";
let thought = "medium";

document.addEventListener("fixture-external-credential-change", (event) => {
  if (event instanceof CustomEvent) connected = event.detail === true;
});

document.addEventListener("fixture-runtime-catalog-push", (event) => {
  if (event instanceof CustomEvent) {
    connected = event.detail === true;
    modelSelectionChanged.fire({
      revision: refreshes + 1,
      providers: [],
    } as unknown as ModelSelectionView);
  }
});

function fixtureModel(id: string, name: string) {
  return {
    id,
    name,
    contextWindow: 200_000,
    maxTokens: 32_000,
    reasoning: true,
    thinkingLevels: ["off", "low", "medium", "high"],
    input: ["text"] as ("text" | "image")[],
    api: "openai-chat",
  };
}

function catalog(): ZCodePiModelsMutateResult {
  return {
    providers: [
      {
        id: "fixture",
        name: "Fixture Provider",
        baseUrl: "https://fixture.invalid/v1",
        api: "openai-chat",
        hasApiKey: true,
        models: [
          fixtureModel("fixture-model", "Fixture Model"),
          fixtureModel("fixture-reasoning", "Fixture Reasoning"),
        ],
      },
    ],
    availableModels: connected
      ? [
          {
            providerId: "fixture-oauth",
            providerName: "Fixture OAuth",
            providerApi: "openai-chat",
            model: fixtureModel("fixture-oauth-model", "Fixture OAuth Model"),
          },
        ]
      : [],
    defaultProvider: "fixture",
    defaultModel: modelId,
    defaultThought: thought,
    titleSummaryEnabled: true,
  };
}

const session = {
  async mutatePiModels(params: ZCodePiModelsMutateParams) {
    if (params.action === "get") {
      refreshes += 1;
      root.dataset.refreshes = String(refreshes);
    }
    if (params.action === "setDefault") {
      if (params.defaultModel) {
        modelId = params.defaultModel;
        root.dataset.model = modelId;
      }
      if (params.defaultThought) {
        thought = params.defaultThought;
        root.dataset.thought = thought;
      }
    }
    return catalog();
  },
} as unknown as IZCodeSessionService;

const agent = {
  onPiProviderAuthEvent: events.event,
  async requestPiProviderAuth(input: { action: string; operationId?: string; answer?: string }) {
    if (input.action === "list") {
      return {
        status: "ok",
        providers: [
          {
            name: "Fixture OAuth",
            providerId: "fixture-oauth",
            methods: [{ type: "oauth", name: "OAuth" }],
            configured: connected,
            storedCredential: connected ? "oauth" : null,
          },
          {
            name: "API-only Provider",
            providerId: "api-only",
            methods: [{ type: "api_key", name: "API key" }],
            configured: false,
            storedCredential: null,
          },
        ],
      };
    }
    if (input.action === "start") return { status: "accepted", operationId: "fixture-operation" };
    if (input.action === "logout") {
      connected = false;
      return { status: "ok" };
    }
    const scope = { workspace, operationId: input.operationId };
    if (input.action === "activate") {
      events.fire({
        ...scope,
        kind: "notice",
        event: { type: "auth_url", url: "https://example.invalid/authorize" },
      });
      events.fire({
        ...scope,
        kind: "prompt",
        requestId: "fixture-prompt",
        prompt: { type: "manual_code", message: "Fixture authorization code" },
      });
    }
    if (input.action === "cancel")
      events.fire({ ...scope, kind: "outcome", result: { status: "cancelled" } });
    if (input.action === "answer") {
      connected = input.answer === "fixture-code";
      events.fire({
        ...scope,
        kind: "outcome",
        result: connected ? { status: "ok" } : { status: "error", code: "login-failed" },
      });
    }
    return { status: "ok" };
  },
} as unknown as Pick<IZCodeAgentService, "requestPiProviderAuth" | "onPiProviderAuthEvent">;

const modelSelectionService = {
  async getView() {
    return { revision: refreshes + 1, providers: [] } as unknown as ModelSelectionView;
  },
  onDidChange: modelSelectionChanged.event,
} as IModelSelectionService;

const platform = { openExternal() {} } as IPlatformService;
const services = {
  modelSelectionService,
  zcodeAgentService: agent,
  zcodeSessionService: session,
} as unknown as IServiceAccessor;

createRoot(root).render(
  <PlatformProvider platform={platform}>
    <ServiceProvider services={services}>
      <ZCodeIntlProvider initialLocale="en-US">
        <PiModelCatalogSection showProviderAuth workspacePath={workspace.workspacePath} />
      </ZCodeIntlProvider>
    </ServiceProvider>
  </PlatformProvider>,
);
