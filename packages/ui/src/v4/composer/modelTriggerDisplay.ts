import {
  BUILTIN_MODEL_PROVIDER_IDS,
  resolveModelProviderFamilyIdByProviderId,
} from "@picode/shared";
import type { IntlInstance } from "@/i18n/IntlProvider.js";
import type { ModelSelectGroup } from "@/ModelConfigSelect.js";

interface ModelTriggerContext {
  modelGroups: readonly ModelSelectGroup[];
  normalizedValue: string;
  fallbackLabel: string;
  providerId: string | undefined;
  providerName?: string;
}

function findModelLabel({ modelGroups, normalizedValue }: ModelTriggerContext): string | undefined {
  for (const group of modelGroups) {
    const item = group.items.find((item) => item.value === normalizedValue);
    if (item) return item.name;
  }
}

export function formatModelChangeLabel(
  providerId: string | undefined,
  providerName: string | undefined,
  modelName: string,
  intl: Pick<IntlInstance, "formatMessage">,
): string {
  let planLabelId: string;
  // 切换记录必须保留当时的套餐身份，不能从当前连接或可用模型目录反推历史套餐。
  switch (providerId) {
    case BUILTIN_MODEL_PROVIDER_IDS.zaiIndividualCodingPlan:
    case BUILTIN_MODEL_PROVIDER_IDS.bigmodelIndividualCodingPlan:
      planLabelId = "settings.modelProvider.connectionMode.codingPlan";
      break;
    case BUILTIN_MODEL_PROVIDER_IDS.zaiStartPlan:
    case BUILTIN_MODEL_PROVIDER_IDS.bigmodelStartPlan:
      planLabelId = "settings.modelProvider.connectionMode.startPlan";
      break;
    case BUILTIN_MODEL_PROVIDER_IDS.zaiTeamCodingPlan:
    case BUILTIN_MODEL_PROVIDER_IDS.bigmodelTeamCodingPlan:
      planLabelId = "settings.modelProvider.connectionMode.teamPlan";
      break;
    default:
      return formatProviderModelLabel(providerId, providerName, modelName);
  }
  return `${modelName}(${intl.formatMessage({ id: planLabelId })})`;
}

export function formatProviderModelLabel(
  providerId: string | undefined,
  providerName: string | undefined,
  modelName: string,
): string {
  // Z.ai / BigModel 的内置连接名属于产品固定入口，拼进模型文案会重复展示
  // “Coding Plan”等连接信息；切换提示额外通过 formatModelChangeLabel 标明套餐类型。
  if (providerId && resolveModelProviderFamilyIdByProviderId(providerId)) {
    return modelName;
  }

  const normalizedProviderName = providerName?.trim();
  return normalizedProviderName ? `${normalizedProviderName}/${modelName}` : modelName;
}

export function resolveV4ModelTriggerLabel(context: ModelTriggerContext): string {
  const model = findModelLabel(context);
  if (!model) return context.fallbackLabel;
  return formatProviderModelLabel(
    context.providerId,
    context.providerName?.trim() || context.providerId,
    model,
  );
}

export function resolveV4ModelTriggerDisplay(
  context: ModelTriggerContext & { selectedModelLabel?: string },
): { modelLabel: string; fullLabel: string } {
  // 模型名本身可含斜杠；直接用目录或插件的显示名，不从完整名称反拆。
  const modelLabel = context.selectedModelLabel || findModelLabel(context);
  if (!modelLabel) return { modelLabel: context.fallbackLabel, fullLabel: context.fallbackLabel };

  const provider = context.providerName?.trim() || context.providerId;
  return { modelLabel, fullLabel: provider ? `${provider}/${modelLabel}` : modelLabel };
}
