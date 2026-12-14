import { Emitter, type Event } from "@picode/rpc";
import type { ModelSelectionView } from "@picode/provider";
import type { IModelSelectionService } from "../model-provider/providerFacadeServices.js";

export interface PiCatalogModel {
  providerId: string;
  modelId: string;
  name?: string;
  thoughtLevels?: readonly string[];
  supportsFastMode?: boolean;
  contextWindow?: number;
}

export interface PiModelCatalogSnapshot {
  models: readonly PiCatalogModel[];
  defaultProvider?: string;
  defaultModel?: string;
  defaultThought?: string;
}

const FALLBACK_THOUGHTS = ["off", "low", "medium", "high"] as const;
const changed = new Emitter<ModelSelectionView>();
let current: ModelSelectionView | null = null;
let snapshot: PiModelCatalogSnapshot | null = null;
let revision = 1;

function thoughtsOf(model: PiCatalogModel): string[] {
  // 宿主明确给出空列表表示该模型没有可选档位，不能回退成四档。
  return [...(model.thoughtLevels ?? FALLBACK_THOUGHTS)];
}

export function toPiModelSelectionView(catalog: PiModelCatalogSnapshot): ModelSelectionView {
  const groups = new Map<string, PiCatalogModel[]>();
  for (const model of catalog.models) {
    const list = groups.get(model.providerId);
    if (list) list.push(model);
    else groups.set(model.providerId, [model]);
  }
  const providers = [...groups.entries()].map(([providerId, models]) => ({
    providerId,
    providerName: providerId,
    templateId: "custom",
    config: { api: { type: "openai-chat-completions" as const } },
    models: models.map((model) => ({
      modelId: model.modelId,
      config: {
        ...(model.supportsFastMode ? { supportsFastMode: true } : {}),
        optionSpecs: {
          reasoningLevel: { values: thoughtsOf(model) },
        },
        ...(typeof model.contextWindow === "number" &&
        Number.isFinite(model.contextWindow) &&
        model.contextWindow > 0
          ? { properties: { contextWindow: Math.floor(model.contextWindow) } }
          : {}),
      },
    })),
  }));
  const preferredModel = catalog.models.find(
    (model) => model.providerId === catalog.defaultProvider && model.modelId === catalog.defaultModel,
  ) ?? catalog.models[0];
  const preferredThoughts = preferredModel ? thoughtsOf(preferredModel) : [...FALLBACK_THOUGHTS];
  const preferredThought =
    catalog.defaultThought && preferredThoughts.includes(catalog.defaultThought)
      ? catalog.defaultThought
      : preferredThoughts.includes("medium")
        ? "medium"
        : preferredThoughts[0];
  return {
    revision,
    providers,
    ...(preferredModel
      ? {
          preferredSelection: {
            providerId: preferredModel.providerId,
            modelId: preferredModel.modelId,
            ...(preferredThought ? { options: { reasoningLevel: preferredThought } } : {}),
          },
        }
      : {}),
  } as unknown as ModelSelectionView;
}

export function publishPiModelCatalog(catalog: PiModelCatalogSnapshot): ModelSelectionView | null {
  // 退出最后一个 OAuth 供应商时，空快照也代表成功读取的目录。
  if (catalog.models.length === 0 && current === null) return null;
  revision += 1;
  snapshot = catalog;
  current = toPiModelSelectionView(catalog);
  changed.fire(current);
  return current;
}

export function getPiModelSelectionView(): ModelSelectionView | null {
  return current;
}

export function getPiModelCatalogSnapshot(): PiModelCatalogSnapshot | null {
  return snapshot;
}

export const onDidChangePiModelCatalog: Event<ModelSelectionView> = changed.event;

function withSelection(
  view: ModelSelectionView,
  input?: {
    selection: {
      providerId: string;
      modelId: string;
      options?: { reasoningLevel?: string; fastMode?: boolean };
    } | null;
  },
): ModelSelectionView {
  if (!input) return view;
  const selection = input.selection;
  if (!selection) {
    return { ...view, effectiveSelection: null, selectionIssue: "selection-missing" };
  }
  const model = view.providers
    .find((provider) => provider.providerId === selection.providerId)
    ?.models.find((candidate) => candidate.modelId === selection.modelId);
  if (!model) {
    return { ...view, effectiveSelection: null, selectionIssue: "model-not-found" };
  }
  const values = model.config.optionSpecs.reasoningLevel.values;
  const reasoningLevel = selection.options?.reasoningLevel;
  const options = {
    ...(reasoningLevel && values.includes(reasoningLevel) ? { reasoningLevel } : {}),
    ...(selection.options?.fastMode && model.config.supportsFastMode ? { fastMode: true } : {}),
  };
  return {
    ...view,
    effectiveSelection: {
      providerId: selection.providerId,
      modelId: selection.modelId,
      ...(Object.keys(options).length ? { options } : {}),
    },
  };
}

export function createPiModelCatalogCoordinator(
  publish: (catalog: PiModelCatalogSnapshot) => ModelSelectionView | null = publishPiModelCatalog,
) {
  const epochByWorkspaceKey = new Map<string, number>();
  const seqByClient = new WeakMap<object, number>();

  return {
    beginPresentationRead(workspaceKey: string): number {
      const nextEpoch = (epochByWorkspaceKey.get(workspaceKey) ?? 0) + 1;
      epochByWorkspaceKey.set(workspaceKey, nextEpoch);
      return nextEpoch;
    },
    commitPresentationRead(
      workspaceKey: string,
      requestEpoch: number,
      catalog: PiModelCatalogSnapshot,
    ): boolean {
      if (epochByWorkspaceKey.get(workspaceKey) !== requestEpoch) return false;
      publish(catalog);
      return true;
    },
    acceptCatalogPush(
      workspaceKey: string,
      client: object,
      catalogSeq: number,
      catalog: PiModelCatalogSnapshot,
    ): boolean {
      const previousSeq = seqByClient.get(client) ?? 0;
      if (catalogSeq <= previousSeq) return false;
      seqByClient.set(client, catalogSeq);
      epochByWorkspaceKey.set(workspaceKey, (epochByWorkspaceKey.get(workspaceKey) ?? 0) + 1);
      publish(catalog);
      return true;
    },
  };
}

export function overlayPiModelSelectionService(
  base: IModelSelectionService,
): IModelSelectionService {
  const getView: IModelSelectionService["getView"] = async (input) => {
    const pi = getPiModelSelectionView();
    return pi ? withSelection(pi, input) : base.getView(input);
  };
  return {
    getView,
    onDidChange: (listener) => {
      const fromBase = base.onDidChange(() => {
        void getView().then(listener, () => undefined);
      });
      const fromPi = onDidChangePiModelCatalog((view) => listener(withSelection(view)));
      return {
        dispose() {
          fromBase.dispose();
          fromPi.dispose();
        },
      };
    },
  };
}
