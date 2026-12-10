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
  fullModelLabel: string;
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
  fullModelLabel,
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
        { model: fullModelLabel, level: levelLabel },
      )
    : fullModelLabel;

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
        selectionSummary={menu.normalizedValue ? fullLabel : undefined}
      />
      {showEffort && (
        <PopoverContent
          side="top"
          align="center"
          collisionPadding={8}
          aria-label={fullLabel}
          // 固定宽度曾让渠道/模型名折行；按内容扩宽，放不下时只省略模型行的文字。
          className="w-max min-w-[min(16rem,var(--radix-popover-content-available-width))] max-w-[min(28rem,var(--radix-popover-content-available-width))] gap-0 border-popover-border p-0"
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
            modelLabel={fullModelLabel}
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
