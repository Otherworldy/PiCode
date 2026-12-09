import { useLayoutEffect, useRef, type ComponentProps } from "react";
import type { ZCodeConfigOption } from "@picode/shared";
import { ModelConfigSelect } from "@/ModelConfigSelect.js";
import { getComposerThoughtLevelName } from "@/chat-input-toolbar/thoughtLevelOptions.js";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover.js";
import type { IntlInstance } from "@/i18n/IntlProvider.js";
import {
  isCoarseTouchDevice,
  shouldRestoreChatInputFocusAfterPickerClose,
} from "@/lib/pickerFocus.js";
import { ComposerThoughtLevelScale } from "@/v4/composer/ComposerThoughtLevelScale.js";

type Props = ComponentProps<typeof ModelConfigSelect> & {
  thoughtOption: ZCodeConfigOption | null;
  preferredLevel?: string;
  intl: IntlInstance;
  gestureKey: string;
  effortShortcutLabel: string;
  effortOpen: boolean;
  onEffortOpenChange: (open: boolean) => void;
  onChooseEffort: (value: string) => void;
  onOpenChange: (open: boolean) => void;
};

export function ComposerModelPicker({
  thoughtOption,
  preferredLevel,
  intl,
  gestureKey,
  effortShortcutLabel,
  effortOpen,
  onEffortOpenChange,
  onChooseEffort,
  ...menu
}: Props) {
  const returnFocus = useRef(false);
  const sliderRef = useRef<HTMLDivElement>(null);
  const levels =
    thoughtOption?.options?.map((entry) => ({
      value: entry.value,
      label: getComposerThoughtLevelName(entry.value),
    })) ?? [];
  const selected = levels.findIndex((entry) => entry.value === thoughtOption?.currentValue);
  const hasLevels = !!menu.normalizedValue && levels.length > 0;
  const canAdjust = hasLevels && (levels.length > 1 || selected < 0);
  const showEffort = canAdjust && !menu.disabled && effortOpen;
  const levelLabel =
    levels[selected]?.label ?? intl.formatMessage({ id: "chat.toolbar.thoughtLevel.placeholder" });
  const fullLabel = hasLevels
    ? intl.formatMessage(
        { id: "chat.toolbar.model.withEffort" },
        { model: menu.triggerLabel, level: levelLabel },
      )
    : menu.triggerLabel;

  useLayoutEffect(() => {
    if (effortOpen && !showEffort) onEffortOpenChange(false);
  }, [effortOpen, showEffort, onEffortOpenChange]);

  return (
    <Popover open={showEffort} onOpenChange={onEffortOpenChange}>
      {/* Ctrl+M 会聚焦触发器；弹层打开时禁用它的提示，避免提示先于模型菜单吞掉 Escape。 */}
      <ModelConfigSelect
        {...menu}
        tooltipTitle={fullLabel}
        suppressTriggerTooltip={showEffort || menu.open}
        triggerPrimitive={canAdjust && !menu.open ? PopoverTrigger : undefined}
        triggerBadge={
          hasLevels && (
            <span
              aria-hidden="true"
              data-composer-collapse-priority="3"
              className="inline-flex min-w-0 max-w-24 items-center gap-1 text-foreground-subtle data-[composer-compact=true]:hidden group-data-[composer-model-icon=true]/toolbar:hidden"
            >
              <span>·</span>
              <span className="truncate">{levelLabel}</span>
            </span>
          )
        }
      />
      {showEffort && (
        <PopoverContent
          side="top"
          align="center"
          collisionPadding={8}
          aria-label={fullLabel}
          className="composer-effort-panel w-64 max-w-(--radix-popover-content-available-width) gap-1.5 border-popover-border px-3 pt-2 pb-1.5"
          onOpenAutoFocus={(event) => {
            if (!sliderRef.current) return;
            event.preventDefault();
            sliderRef.current.focus({ preventScroll: true });
          }}
          onEscapeKeyDown={() => {
            returnFocus.current = true;
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (!returnFocus.current) return;
            returnFocus.current = false;
            // 切换到模型菜单不抢焦点；只有桌面选档或 Escape 才恢复输入焦点。
            if (
              menu.focusSelectorOnClose &&
              shouldRestoreChatInputFocusAfterPickerClose({
                isCoarseTouchDevice: isCoarseTouchDevice(),
              })
            ) {
              document
                .querySelector<HTMLElement>(menu.focusSelectorOnClose)
                ?.focus({ preventScroll: true });
            }
          }}
        >
          <ComposerThoughtLevelScale
            key={gestureKey}
            sliderRef={sliderRef}
            modelLabel={menu.triggerLabelValue ?? menu.triggerLabel}
            onOpenModels={() => menu.onOpenChange(true)}
            shortcutLabel={effortShortcutLabel}
            preferredLevel={preferredLevel}
            levels={levels}
            selected={selected}
            intl={intl}
            onChoose={(value, close) => {
              onChooseEffort(value);
              if (close) {
                returnFocus.current = true;
                onEffortOpenChange(false);
              }
            }}
          />
        </PopoverContent>
      )}
    </Popover>
  );
}
