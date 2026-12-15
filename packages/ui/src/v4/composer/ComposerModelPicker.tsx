import { useLayoutEffect, useRef, type ComponentProps, type ReactNode } from "react";
import { ZapIcon } from "lucide-react";
import type { ZCodeConfigOption } from "@picode/shared";
import { ModelConfigSelect } from "@/ModelConfigSelect.js";
import { getComposerThoughtLevelName } from "@/chat-input-toolbar/thoughtLevelOptions.js";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover.js";
import type { IntlInstance } from "@/i18n/IntlProvider.js";
import {
  isCoarseTouchDevice,
  shouldRestoreChatInputFocusAfterPickerClose,
} from "@/lib/pickerFocus.js";
import {
  ComposerThoughtLevelScale,
  effortStyle,
  type ComposerFastMode,
} from "@/v4/composer/ComposerThoughtLevelScale.js";

type Props = ComponentProps<typeof ModelConfigSelect> & {
  popupItems?: ReactNode;
  modelMenuAvailable?: boolean;
  fullModelLabel: string;
  thoughtOption: ZCodeConfigOption | null;
  preferredLevel?: string;
  fastMode?: ComposerFastMode;
  intl: IntlInstance;
  gestureKey: string;
  effortShortcutLabel: string;
  effortOpen: boolean;
  onEffortOpenChange: (open: boolean) => void;
  onChooseEffort: (value: string) => void;
  onOpenChange: (open: boolean) => void;
};

export function ComposerModelPicker({
  popupItems,
  modelMenuAvailable = true,
  fullModelLabel,
  thoughtOption,
  preferredLevel,
  fastMode,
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
  // Fast 独立于档位，即使没有滑轨也需要保留进入面板的入口。
  const hasFastMode = !!menu.normalizedValue && !!fastMode;
  const canAdjust =
    Boolean(popupItems) || hasFastMode || (hasLevels && (levels.length > 1 || selected < 0));
  const showEffort =
    (hasLevels || hasFastMode || Boolean(popupItems)) && !menu.disabled && effortOpen;
  const selectedLevel = selected >= 0 ? levels[selected]?.label : undefined;
  // 未选档位时不把占位当档位拼进提示或读屏名称。
  const modelLabel = selectedLevel
    ? intl.formatMessage(
        { id: "chat.toolbar.model.withEffort" },
        { model: fullModelLabel, level: selectedLevel },
      )
    : fullModelLabel;
  const fastEnabled = hasFastMode && fastMode.enabled;
  const fullLabel = fastEnabled
    ? intl.formatMessage({ id: "chat.toolbar.model.withFastMode" }, { model: modelLabel })
    : modelLabel;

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
        triggerPrimitive={(canAdjust || showEffort) && !menu.open ? PopoverTrigger : undefined}
        selectionSummary={menu.normalizedValue ? fullLabel : undefined}
        triggerIconClassName={fastEnabled ? "hidden" : menu.triggerIconClassName}
        triggerBadge={
          <>
            {fastEnabled && (
              <ZapIcon
                data-slot="model-trigger-fast"
                aria-hidden="true"
                className="size-3.5 shrink-0 fill-current text-yellow-500"
              />
            )}
            {selectedLevel && (
              <span
                aria-hidden="true"
                data-slot="model-trigger-level"
                data-composer-collapse-priority="3"
                style={effortStyle(selected, levels.length - 1)}
                className="composer-effort-value inline-flex min-w-0 max-w-24 shrink items-center gap-1 data-[composer-compact=true]:hidden group-data-[composer-model-icon=true]/toolbar:hidden"
              >
                <span>·</span>
                <span className="truncate">{selectedLevel}</span>
              </span>
            )}
          </>
        }
      />
      {showEffort && (
        <PopoverContent
          side="top"
          align="center"
          collisionPadding={8}
          aria-label={fullLabel}
          // 固定宽度曾让渠道/模型名折行；按内容扩宽，放不下时只省略模型行的文字。
          className="w-max min-w-[min(16rem,var(--radix-popover-content-available-width))] max-w-[min(28rem,var(--radix-popover-content-available-width))] max-h-[var(--radix-popover-content-available-height)] gap-0 overflow-y-auto border-popover-border p-0"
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
            // 切换到模型菜单不抢焦点；只有桌面按 Escape 才恢复输入焦点。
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
            onOpenModels={modelMenuAvailable ? () => menu.onOpenChange(true) : undefined}
            shortcutLabel={effortShortcutLabel}
            preferredLevel={preferredLevel}
            fastMode={fastMode}
            levels={levels}
            selected={selected}
            intl={intl}
            onChoose={onChooseEffort}
          />
          {popupItems}
        </PopoverContent>
      )}
    </Popover>
  );
}
