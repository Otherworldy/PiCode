import type { ModelSelection } from "@picode/shared";
import {
  submissionModeSchema,
  type CommandPayloadMap,
  type SessionConfigState,
  type SubmissionMode,
} from "@picode/shared/picode-protocol-v4";
import type { ModelSelectionView } from "@picode/services";
import { validateModelSelectionOptions } from "@picode/provider";

export interface ComposerSubmissionConfig {
  modelSelection: ModelSelection;
  mode: SubmissionMode;
  planEnabled: boolean;
}

/** 运行中连续切换时快照可能仍是旧值，按点击顺序交由 Host 判定 noop。 */
export function createRunningModelSwitch(
  config: Partial<SessionConfigState>,
): CommandPayloadMap["switchModelConfig"] | null {
  const { provider, model, thought, modelSelection } = config;
  // 插件配置只能随下一次 Submission 冻结，不能通过平铺命令切换。
  if (!provider || !model || modelSelection?.options?.pluginConfiguration !== undefined) return null;
  return { provider, model, thought: thought ?? "", fastMode: modelSelection?.options?.fastMode === true };
}

/** 在点击提交的瞬间，把 Composer 意图冻结成本次 Submission 的执行配置。 */
export function createComposerSubmissionConfig(
  composer:
    | { mode?: string; planEnabled?: boolean; modelSelection?: ModelSelection }
    | null
    | undefined,
  view: ModelSelectionView | null,
  configuredModels: readonly Pick<ModelSelection, "providerId" | "modelId">[] = [],
): ComposerSubmissionConfig | null {
  // 只读子会话和未挂载 Composer 的 SessionPane 不提供草稿；这类场景没有可提交配置，
  // 不能因为渲染提交门禁而读取 undefined 并让整个会话区域崩溃。
  if (!composer) {
    return null;
  }
  const selection = composer.modelSelection;
  // 省略开关时旧 Host 选择可能仍开着加速，显式冻结界面当前展示的值。
  const fastMode = selection?.options?.fastMode === true;
  const mode = submissionModeSchema.safeParse(composer.mode ?? "build");
  if (!mode.success) return null;
  if (selection?.options?.pluginConfiguration && configuredModels.some((model) =>
    model.providerId === selection.providerId && model.modelId === selection.modelId,
  )) {
    return Object.freeze({
      mode: mode.data === "plan" ? "build" : mode.data,
      planEnabled: false,
      modelSelection: Object.freeze({ ...selection, options: Object.freeze({ ...selection.options, fastMode }) }),
    });
  }
  const catalogHasProviders = (view?.providers.length ?? 0) > 0;
  const model =
    selection &&
    view?.providers
      .find((provider) => provider.providerId === selection.providerId)
      ?.models.find((candidate) => candidate.modelId === selection.modelId);
  if (catalogHasProviders) {
    if (!selection || !model) return null;
    const hasLevels = model.config.optionSpecs.reasoningLevel.values.length > 0;
    if (hasLevels && !validateModelSelectionOptions(model, selection).ok) return null;
    return Object.freeze({
      mode: mode.data === "plan" ? "build" : mode.data,
      // 计划模式由通用插件会话模式（activePluginMode）承载，不再把旧 planEnabled 发给 Host。
      planEnabled: false,
      modelSelection: Object.freeze({
        providerId: selection.providerId,
        modelId: selection.modelId,
        options: Object.freeze({
          ...(hasLevels ? { reasoningLevel: selection.options?.reasoningLevel } : {}),
          fastMode,
        }),
      }),
    });
  }
  // Pi Host：PiCode registry 为空时不再挡发送。Host 用 Pi ModelRuntime 当前/默认模型。
  return Object.freeze({
    mode: mode.data === "plan" ? "build" : mode.data,
    planEnabled: false,
    modelSelection: Object.freeze({
      providerId: selection?.providerId || "pi",
      modelId: selection?.modelId || "default",
      options: Object.freeze({
        reasoningLevel: selection?.options?.reasoningLevel || "medium",
        fastMode,
      }),
    }),
  });
}
