import { memo, useCallback, useMemo } from "react";
import {
  ChevronDownIcon,
  LayoutTemplateIcon,
  TargetIcon,
  XIcon,
} from "lucide-react";
import {
  TID_CHAT_MODE_SELECT_TRIGGER,
  TID_CHAT_MODE_SELECT_ITEM,
  TID_V4_COMPOSER_INPUT,
  ZCODE_AGENT_PROVIDER,
  getZCodeAgentAvailableModes,
  testId,
  type ZCodeConfigOption,
} from "@picode/shared";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuCheckboxItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu.js";
import { Button } from "@/components/ui/button.js";
import { cn } from "@/components/lib/utils.js";
import {
  getModeOptionDisplayLabel,
  getModeOptionDescriptionMessageId,
  resolveModeOptionIcon,
} from "@/chat-input-toolbar/display.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { isCoarseTouchDevice } from "@/lib/pickerFocus.js";
import {
  resolvePluginModeDescription,
  resolvePluginModeTitle,
  usePluginGuiModes,
} from "@/native-plugin-gui/index.js";
import { PluginUiIcon } from "@/native-plugin-ui/index.js";
import { useShortcutCommandLabel } from "@/shortcuts/useShortcutBindings.js";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import {
  encodePluginModeSwitch,
  samePluginMode,
} from "@/v4/composer/pluginSessionMode.js";
import {
  getNextConfigSelectValue,
  useToolbarShortcutBindings,
} from "@/v4/composer/toolbarShortcuts.js";
import type { V4ComposerToolbarProps } from "@/v4/composer/V4ComposerToolbar.js";

function noop(): void {}

/** 权限为单选；会话模式列表由已启用的模式插件动态投影（零启用插件即零入口）。 */
function V4ComposerModeSwitchImpl({
  provider,
  draftConfig,
  disabled,
  activeConfigPicker,
  onConfigPickerOpenChange,
  onSwitchMode,
  activePluginMode = null,
  goalSelected = false,
  uiDesignActive = false,
}: Pick<
  V4ComposerToolbarProps,
  | "workspacePath"
  | "workspaceIdentity"
  | "provider"
  | "draftConfig"
  | "disabled"
  | "activeConfigPicker"
  | "onConfigPickerOpenChange"
  | "onSwitchMode"
  | "activePluginMode"
  | "goalActive"
  | "goalSelected"
> & { uiDesignActive?: boolean }) {
  const { intl, locale } = useZCodeIntl();
  const displayProvider = provider ?? ZCODE_AGENT_PROVIDER;
  const modeShortcutLabel = useShortcutCommandLabel("cycleSessionMode");
  const pluginModes = usePluginGuiModes();
  const modes = getZCodeAgentAvailableModes();
  const permissions = modes.filter((mode) => mode.id !== "plan");
  const selected = permissions.find((mode) => mode.id === draftConfig?.mode);
  const label = (mode: (typeof modes)[number]) =>
    getModeOptionDisplayLabel(intl, displayProvider, { value: mode.id, name: mode.name });
  const activePluginModeMeta = useMemo(
    () =>
      activePluginMode
        ? pluginModes.find((item) => samePluginMode(activePluginMode, item)) ?? null
        : null,
    [activePluginMode, pluginModes],
  );
  const modeOption = useMemo<ZCodeConfigOption>(
    () => ({
      id: "mode",
      name: "Mode",
      category: "mode",
      type: "select",
      currentValue: draftConfig?.mode ?? "build",
      options: getZCodeAgentAvailableModes()
        .filter((mode) => mode.id !== "plan")
        .map((mode) => ({ value: mode.id, name: mode.name })),
    }),
    [draftConfig?.mode],
  );
  const cycle = useCallback(() => {
    const next = getNextConfigSelectValue(modeOption);
    if (next) onSwitchMode(next);
  }, [modeOption, onSwitchMode]);
  useToolbarShortcutBindings({
    hasAnyOption: Boolean(selected),
    toolbarDisabled: disabled,
    modelMenuDisabled: true,
    modeOption,
    onCycleSessionMode: cycle,
    onOpenModelMenu: noop,
    onCycleThoughtLevel: noop,
  });
  if (!selected) return null;
  const Icon = resolveModeOptionIcon(selected.id);
  return (
    <div className="flex min-w-0 items-center gap-1">
      <DropdownMenu
        open={activeConfigPicker === "mode"}
        onOpenChange={(open) => onConfigPickerOpenChange("mode", open)}
      >
        <ControlHintTooltip
          title={intl.formatMessage({ id: "chat.toolbar.mode.label" })}
          shortcut={modeShortcutLabel}
          open={activeConfigPicker === "mode" ? false : undefined}
        >
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              disabled={disabled}
              data-testid={TID_CHAT_MODE_SELECT_TRIGGER}
              data-composer-collapse-priority="1"
              aria-label={intl.formatMessage({ id: "chat.toolbar.mode.label" })}
              className={cn(
                "group/mode h-7 gap-1 rounded-lg px-2 text-ui-base data-[composer-compact=true]:w-7 data-[composer-compact=true]:px-0",
                selected.id === "yolo" && "text-warning hover:text-warning",
              )}
            >
              <Icon className="size-4" />
              <span className="inline group-data-[composer-compact=true]/mode:hidden">
                {label(selected)}
              </span>
              <ChevronDownIcon className="size-3.5 group-data-[composer-compact=true]/mode:hidden" />
            </Button>
          </DropdownMenuTrigger>
        </ControlHintTooltip>
        <DropdownMenuContent
          side="top"
          sideOffset={4}
          className="w-64"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (!isCoarseTouchDevice())
              document
                .querySelector<HTMLElement>(`[data-testid="${TID_V4_COMPOSER_INPUT}"]`)
                ?.focus();
          }}
        >
          <DropdownMenuCheckboxItem
            checked={goalSelected}
            disabled={disabled}
            onCheckedChange={(checked) => onSwitchMode(checked ? "goal" : "goal-off")}
            data-testid={testId(TID_CHAT_MODE_SELECT_ITEM, "goal")}
            className="min-h-13 items-start gap-3 py-2"
          >
            <TargetIcon className="mt-0.5 size-4.5 shrink-0" />
            <span className="flex min-w-0 flex-col gap-0.5">
              <span>{intl.formatMessage({ id: "mode.goal" })}</span>
              <span className="text-ui-sm text-foreground-subtle">
                {intl.formatMessage({ id: "mode.description.goal" })}
              </span>
            </span>
          </DropdownMenuCheckboxItem>
          {pluginModes.map((pluginMode) => {
            const checked = samePluginMode(activePluginMode, pluginMode);
            const title = resolvePluginModeTitle(pluginMode, locale);
            const description = resolvePluginModeDescription(pluginMode, locale);
            return (
              <DropdownMenuCheckboxItem
                key={`${pluginMode.pluginId}:${pluginMode.modeId}`}
                checked={checked}
                disabled={disabled}
                onCheckedChange={(nextChecked) =>
                  onSwitchMode(
                    nextChecked
                      ? encodePluginModeSwitch({
                          pluginId: pluginMode.pluginId,
                          modeId: pluginMode.modeId,
                        })
                      : encodePluginModeSwitch(null),
                  )
                }
                data-testid={testId(TID_CHAT_MODE_SELECT_ITEM, `plugin-${pluginMode.modeId}`)}
                className="min-h-13 items-start gap-3 py-2"
              >
                <PluginUiIcon
                  name={pluginMode.icon}
                  className="mt-0.5 size-4.5 shrink-0"
                />
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span>{title}</span>
                  {description && (
                    <span className="text-ui-sm text-foreground-subtle">{description}</span>
                  )}
                </span>
              </DropdownMenuCheckboxItem>
            );
          })}
          <DropdownMenuCheckboxItem
            checked={uiDesignActive}
            disabled={disabled}
            onCheckedChange={(checked) => onSwitchMode(checked ? "ui-design" : "ui-design-off")}
            data-testid={testId(TID_CHAT_MODE_SELECT_ITEM, "ui-design")}
            className="min-h-13 items-start gap-3 py-2"
          >
            <LayoutTemplateIcon className="mt-0.5 size-4.5 shrink-0" />
            <span className="flex min-w-0 flex-col gap-0.5">
              <span>{intl.formatMessage({ id: "mode.uiDesign" })}</span>
              <span className="text-ui-sm text-foreground-subtle">
                {intl.formatMessage({ id: "mode.description.uiDesign" })}
              </span>
            </span>
          </DropdownMenuCheckboxItem>
          <DropdownMenuSeparator />
          <DropdownMenuRadioGroup value={selected.id} onValueChange={onSwitchMode}>
            {permissions.map((mode) => {
              const ModeIcon = resolveModeOptionIcon(mode.id);
              const descriptionId = getModeOptionDescriptionMessageId(displayProvider, {
                value: mode.id,
              });
              return (
                <DropdownMenuRadioItem
                  key={mode.id}
                  value={mode.id}
                  data-testid={testId(TID_CHAT_MODE_SELECT_ITEM, mode.id)}
                  className="min-h-13 items-start gap-3 py-2"
                >
                  <ModeIcon className="mt-0.5 size-4.5 shrink-0" />
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span>{label(mode)}</span>
                    {descriptionId && (
                      <span className="text-ui-sm text-foreground-subtle">
                        {intl.formatMessage({ id: descriptionId })}
                      </span>
                    )}
                  </span>
                </DropdownMenuRadioItem>
              );
            })}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      {goalSelected && (
        <span data-testid="v4-composer-goal-marker" className="flex items-center gap-1">
          <span
            role="separator"
            aria-orientation="vertical"
            className="h-3 w-px shrink-0 bg-border"
          />
          <ControlHintTooltip title={intl.formatMessage({ id: "chat.goal.removeModeMarker" })}>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={disabled}
              data-composer-collapse-priority="2"
              onClick={() => onSwitchMode("goal-off")}
              aria-label={intl.formatMessage({ id: "chat.goal.removeModeMarker" })}
              className="group/goal h-7 gap-1 rounded-lg px-2 text-ui-base text-foreground-subtle hover:text-foreground-subtle data-[composer-compact=true]:w-7 data-[composer-compact=true]:px-0"
            >
              <TargetIcon className="size-4 group-hover/goal:hidden group-focus-visible/goal:hidden" />
              <XIcon className="hidden size-4 group-hover/goal:block group-focus-visible/goal:block" />
              <span className="inline group-data-[composer-compact=true]/goal:hidden">
                {intl.formatMessage({ id: "mode.goal" })}
              </span>
            </Button>
          </ControlHintTooltip>
        </span>
      )}
      {uiDesignActive && (
        <span data-testid="v4-composer-ui-design-marker" className="flex items-center gap-1">
          <span
            role="separator"
            aria-orientation="vertical"
            className="h-3 w-px shrink-0 bg-border"
          />
          <ControlHintTooltip title={intl.formatMessage({ id: "chat.uiDesign.removeMarker" })}>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={disabled}
              data-composer-collapse-priority="2"
              onClick={() => onSwitchMode("ui-design-off")}
              aria-label={intl.formatMessage({ id: "chat.uiDesign.removeMarker" })}
              className="group/ui-design h-7 gap-1 rounded-lg px-2 text-ui-base text-foreground-subtle hover:text-foreground-subtle data-[composer-compact=true]:w-7 data-[composer-compact=true]:px-0"
            >
              <LayoutTemplateIcon className="size-4 group-hover/ui-design:hidden group-focus-visible/ui-design:hidden" />
              <XIcon className="hidden size-4 group-hover/ui-design:block group-focus-visible/ui-design:block" />
              <span className="inline group-data-[composer-compact=true]/ui-design:hidden">
                {intl.formatMessage({ id: "mode.uiDesign" })}
              </span>
            </Button>
          </ControlHintTooltip>
        </span>
      )}
      {activePluginModeMeta && (
        <span
          data-testid={`v4-composer-plugin-mode-marker-${activePluginModeMeta.modeId}`}
          className="flex items-center gap-1"
        >
          <span
            role="separator"
            aria-orientation="vertical"
            className="h-3 w-px shrink-0 bg-border"
          />
          <ControlHintTooltip
            title={intl.formatMessage(
              { id: "chat.pluginMode.removeMarker" },
              { mode: resolvePluginModeTitle(activePluginModeMeta, locale) },
            )}
          >
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={disabled}
              data-composer-collapse-priority="2"
              onClick={() => onSwitchMode(encodePluginModeSwitch(null))}
              aria-label={intl.formatMessage(
                { id: "chat.pluginMode.removeMarker" },
                { mode: resolvePluginModeTitle(activePluginModeMeta, locale) },
              )}
              className="group/plugin-mode h-7 gap-1 rounded-lg px-2 text-ui-base text-foreground-subtle hover:text-foreground-subtle data-[composer-compact=true]:w-7 data-[composer-compact=true]:px-0"
            >
              <PluginUiIcon
                name={activePluginModeMeta.icon}
                className="size-4 group-hover/plugin-mode:hidden group-focus-visible/plugin-mode:hidden"
              />
              <XIcon className="hidden size-4 group-hover/plugin-mode:block group-focus-visible/plugin-mode:block" />
              <span className="inline group-data-[composer-compact=true]/plugin-mode:hidden">
                {resolvePluginModeTitle(activePluginModeMeta, locale)}
              </span>
            </Button>
          </ControlHintTooltip>
        </span>
      )}
    </div>
  );
}
export const V4ComposerModeSwitch = memo(V4ComposerModeSwitchImpl);
