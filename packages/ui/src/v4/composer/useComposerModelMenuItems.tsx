import { useCallback, useLayoutEffect, useMemo, useRef } from "react";
import { isPluginUiModelMenuSelection } from "@picode/plugin-sdk";
import { resolveLocalizedText, type ModelSelection } from "@picode/shared";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { decodeCustomModelValue, encodeCustomModelValue } from "@/lib/picodeCustomModelValue.js";
import { logger } from "@/logger.js";
import type { ModelSelectGroup } from "@/ModelConfigSelect.js";
import {
  PluginActionItems,
  resolvePluginContributionTitle,
  usePluginGuiSlot,
  type PluginActionItemsProps,
  type PluginGuiCallResult,
  type PluginGuiContribution,
  type PluginGuiFrozenContext,
} from "@/native-plugin-gui/index.js";

const MODEL_MENU_SLOT = "session.composer.modelMenu";
const MODEL_POPUP_SLOT = "session.composer.modelPopup";
const NO_CONTRIBUTIONS: readonly PluginGuiContribution[] = [];

interface ComposerModelMenuInput {
  workspaceKey: string;
  sessionId: string | null;
  modelGroups: readonly ModelSelectGroup[];
  modelCatalogReady?: boolean;
  selectedValue: string;
  selectedModel?: ModelSelection | null;
  enabled: boolean;
  isItemLocked: (value: string) => boolean;
  onPopupAction: () => void;
  onSelectModel: (value: string, pluginConfiguration?: string) => void;
}

function useComposerModelMenuDirectory(workspaceKey: string, sessionId: string | null) {
  const { contributions: menu, dir } = usePluginGuiSlot(MODEL_MENU_SLOT, { sessionId });
  const { contributions: popup } = usePluginGuiSlot(MODEL_POPUP_SLOT, { sessionId });
  // 两个入口共用配置型模型和回执校验，只有展示位置不同。
  const contributions = useMemo(
    () => dir?.workspaceKey === workspaceKey ? [...menu, ...popup] : NO_CONTRIBUTIONS,
    [dir?.workspaceKey, workspaceKey, menu, popup],
  );
  return { contributions, dir: dir?.workspaceKey === workspaceKey ? dir : undefined };
}

export function useConfiguredComposerModels(workspaceKey: string, sessionId: string | null) {
  const { contributions } = useComposerModelMenuDirectory(workspaceKey, sessionId);
  return useMemo(
    () => contributions.flatMap((entry) => entry.configuredModel ? [entry.configuredModel] : []),
    [contributions],
  );
}

function getModelMenuContext(input: ComposerModelMenuInput): PluginGuiFrozenContext {
  const models: NonNullable<PluginGuiFrozenContext["modelMenu"]>["models"] = [];
  const seen = new Set<string>();
  for (const group of input.modelGroups) {
    for (const item of group.items) {
      if (seen.has(item.value) || input.isItemLocked(item.value)) continue;
      const model = decodeCustomModelValue(item.value);
      if (!model?.modelName || model.providerId.length > 200 || model.modelName.length > 500) continue;
      seen.add(item.value);
      const thoughtLevels = item.thoughtLevels && [...new Set(item.thoughtLevels)]
        .filter((level) => level.length > 0 && level.length <= 64).slice(0, 16);
      models.push({
        providerId: model.providerId,
        modelId: model.modelName,
        label: (item.name || model.modelName).slice(0, 300),
        ...(thoughtLevels ? { thoughtLevels } : {}),
      });
      if (models.length === 256) break;
    }
    if (models.length === 256) break;
  }
  const selection = input.selectedModel;
  const reasoningLevel = selection?.options?.reasoningLevel;
  const pluginConfiguration = selection?.options?.pluginConfiguration;
  const options = {
    ...(reasoningLevel && reasoningLevel.length <= 64 ? { reasoningLevel } : {}),
    ...(pluginConfiguration && pluginConfiguration.length <= 4096 ? { pluginConfiguration } : {}),
  };
  const selected = selection?.providerId && selection.providerId.length <= 200 &&
    selection.modelId && selection.modelId.length <= 500
    ? {
        providerId: selection.providerId,
        modelId: selection.modelId,
        ...(Object.keys(options).length ? { options } : {}),
      }
    : null;
  return { modelMenu: { selected, models } };
}

export function useComposerModelMenuItems(input: ComposerModelMenuInput) {
  const { workspaceKey, sessionId, enabled, selectedValue, selectedModel, onSelectModel } = input;
  const { locale } = useZCodeIntl();
  const { contributions, dir } = useComposerModelMenuDirectory(workspaceKey, sessionId);
  const directoryCall = dir?.call;
  const selectionVersion = useRef(0);
  const current = useRef({ input, contributions });
  useLayoutEffect(() => {
    current.current = { input, contributions };
  });
  // 菜单关闭后回执仍有效，但切换输入框目标、连接或选择后应丢弃旧结果。
  useLayoutEffect(
    () => () => {
      selectionVersion.current += 1;
    },
    [directoryCall, enabled, selectedValue, selectedModel?.options?.reasoningLevel,
      selectedModel?.options?.pluginConfiguration, sessionId, workspaceKey],
  );

  const selectModel = useCallback(
    (value: string) => {
      selectionVersion.current += 1;
      onSelectModel(value);
    },
    [onSelectModel],
  );

  const { visibleModelGroups, displayModelGroups, selectedModelLabel } = useMemo(() => {
    const configured = new Map(contributions.flatMap((entry) => entry.configuredModel
      ? [[encodeCustomModelValue(entry.configuredModel.providerId, entry.configuredModel.modelId), entry] as const]
      : []));
    const visibleModelGroups = configured.size === 0 ? input.modelGroups : input.modelGroups
      .map((group) => ({ ...group, items: group.items.filter((item) => !configured.has(item.value)) }))
      .filter((group) => group.items.length > 0);
    const selected = configured.get(selectedValue);
    const selectedModelLabel = resolveLocalizedText(
      locale, selected?.configuredModel?.displayName, selected?.configuredModel?.displayNameI18n,
    );
    const displayModelGroups = !selectedModelLabel && selected && !input.modelGroups.some((group) =>
      group.items.some((item) => item.value === selectedValue))
      ? [...input.modelGroups, {
          key: selectedValue,
          label: selected.configuredModel!.providerId,
          items: [{ key: selectedValue, value: selectedValue, name: resolvePluginContributionTitle(selected, locale) }],
        }]
      : input.modelGroups;
    return { visibleModelGroups, displayModelGroups, selectedModelLabel };
  }, [contributions, input.modelGroups, locale, selectedValue]);

  const onActionDispatch: NonNullable<PluginActionItemsProps["onActionDispatch"]> = (entry, pending) => {
    const version = ++selectionVersion.current;
    const frozenModels = entry.configuredModel ? JSON.stringify(getModelMenuContext(input).modelMenu?.models) : undefined;
    const refreshRevision = dir?.refreshRevision;
    const directoryWasUnavailable = refreshRevision === null || dir?.loading || dir?.loadFailed;
    const applyResult = (result: PluginGuiCallResult, fromConfirmation: boolean) => {
      if (
        directoryWasUnavailable ||
        version !== selectionVersion.current ||
        refreshRevision !== dir?.refreshRevision ||
        result.outcome !== "ok" ||
        !isPluginUiModelMenuSelection(result.data)
      ) return false;
      const { providerId, modelId, configuration } = result.data;
      const latest = current.current;
      const origin = latest.contributions.find((candidate) =>
        candidate.slot === entry.slot &&
        candidate.pluginId === entry.pluginId &&
        candidate.contributionId === entry.contributionId &&
        candidate.viewId === entry.viewId,
      );
      if (!latest.input.enabled || !origin) return false;
      const value = encodeCustomModelValue(providerId, modelId);
      if (latest.input.isItemLocked(value)) return false;
      if (fromConfirmation && (
        latest.input.modelCatalogReady === false ||
        frozenModels !== JSON.stringify(getModelMenuContext(latest.input).modelMenu?.models) ||
        origin.targetSurfaceId !== entry.targetSurfaceId ||
        origin.confirmActionId !== entry.confirmActionId ||
        origin.configuredModel?.providerId !== providerId || origin.configuredModel?.modelId !== modelId
      )) return false;
      if (!fromConfirmation && latest.contributions.some((candidate) =>
        candidate.configuredModel?.providerId === providerId && candidate.configuredModel?.modelId === modelId,
      )) return false;
      const inCatalog = latest.input.modelGroups.some((group) => group.items.some((item) => item.value === value));
      if (!inCatalog && !(fromConfirmation && configuration !== undefined)) return false;
      if (configuration === undefined && value === latest.input.selectedValue) return false;
      if (configuration !== undefined) {
        try {
          JSON.parse(configuration);
        } catch {
          return false;
        }
      }
      selectionVersion.current += 1;
      latest.input.onSelectModel(value, configuration);
      return true;
    };
    if (pending) {
      void pending.then((result) => applyResult(result, false))
        .catch(() => logger.warn("[composer-model-menu] Plugin action failed"));
    } else if (entry.targetSurfaceId && entry.confirmActionId && entry.configuredModel) {
      return { actionId: entry.confirmActionId, onResult: (result) => applyResult(result, true) };
    }
  };

  const actionProps = {
    getFrozenContext: () => getModelMenuContext(input),
    isEntryDisabled: (entry) => Boolean(entry.configuredModel &&
      (input.modelCatalogReady === false || dir?.refreshRevision === null)),
    onActionDispatch,
    respectActionScope: true,
    sessionId,
  } satisfies Omit<PluginActionItemsProps, "mode" | "slot">;

  return {
    selectModel,
    selectedModelLabel,
    displayModelGroups,
    visibleModelGroups,
    items: directoryCall && contributions.some((entry) => entry.slot === MODEL_MENU_SLOT) ? (
      <PluginActionItems {...actionProps} mode="dropdownItems" slot={MODEL_MENU_SLOT} />
    ) : null,
    popupItems: directoryCall && contributions.some((entry) => entry.slot === MODEL_POPUP_SLOT) ? (
      <PluginActionItems
        {...actionProps}
        mode="popupItems"
        slot={MODEL_POPUP_SLOT}
        onAfterTrigger={input.onPopupAction}
        isEntryCurrent={({ configuredModel }) => configuredModel &&
          encodeCustomModelValue(configuredModel.providerId, configuredModel.modelId) === selectedValue}
      />
    ) : null,
  };
}
