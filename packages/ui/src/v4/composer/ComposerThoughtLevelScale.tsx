import {
  useId,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
  type RefObject,
} from "react";
import { CheckIcon, ChevronRightIcon, RotateCcwIcon, ZapIcon } from "lucide-react";
import { testId, TID_CHAT_THOUGHT_LEVEL_SELECT_ITEM } from "@picode/shared";
import { cn } from "@/components/lib/utils.js";
import type { IntlInstance } from "@/i18n/IntlProvider.js";

export function ComposerThoughtLevelScale({
  levels,
  selected,
  modelLabel,
  onOpenModels,
  shortcutLabel,
  preferredLevel,
  intl,
  sliderRef,
  onChoose,
}: {
  levels: readonly { value: string; label: string }[];
  selected: number;
  modelLabel: string;
  onOpenModels: () => void;
  shortcutLabel: string;
  preferredLevel?: string;
  intl: IntlInstance;
  sliderRef: RefObject<HTMLDivElement | null>;
  onChoose: (value: string, close: boolean) => void;
}) {
  const pointer = useRef<number | null>(null);
  const travel = useRef<HTMLSpanElement>(null);
  const [previewIndex, setPreviewIndex] = useState<number | null>(null);
  const [expanded, setExpanded] = useState(false);
  const listId = useId();
  const last = levels.length - 1;
  // 原先用原始指针比例绘制，拖柄会停在两档之间；所有视觉反馈统一从最近的档位派生。
  const shown = previewIndex ?? selected;
  const label = intl.formatMessage({ id: "chat.toolbar.thoughtLevel.label" });
  const valueText =
    levels[shown]?.label ?? intl.formatMessage({ id: "chat.toolbar.thoughtLevel.placeholder" });
  const restoreLabel = intl.formatMessage({ id: "chat.toolbar.thoughtLevel.restorePreferred" });
  const preferred = levels.findIndex((entry) => entry.value === preferredLevel);
  const indexAt = (event: PointerEvent<HTMLDivElement>) => {
    const { left, width } = travel.current!.getBoundingClientRect();
    return Math.round(last * Math.min(1, Math.max(0, (event.clientX - left) / Math.max(1, width))));
  };
  const cancel = () => {
    pointer.current = null;
    setPreviewIndex(null);
  };
  const choose = (index: number, close: boolean) => {
    const level = levels[index];
    if (level) onChoose(level.value, close);
  };
  return (
    <>
      <div className="grid grid-cols-[1.5rem_minmax(0,1fr)_1.5rem] items-start">
        <ZapIcon
          className="mt-1.5 size-3.5 justify-self-center fill-current text-trajectory-reasoning"
          aria-hidden="true"
        />
        <div className="flex min-w-0 flex-col items-center text-center">
          {last > 0 ? (
            <button
              type="button"
              aria-label={intl.formatMessage(
                { id: "chat.toolbar.thoughtLevel.choices" },
                { level: valueText },
              )}
              title={shortcutLabel ? `${label} (${shortcutLabel})` : label}
              aria-expanded={expanded}
              aria-controls={expanded ? listId : undefined}
              onClick={() => setExpanded(!expanded)}
              className="inline-flex max-w-full items-center justify-center gap-0.5 rounded-md px-1 text-ui-lg font-medium text-trajectory-reasoning hover:bg-hover focus-visible:bg-selected"
            >
              <span className="min-w-0 wrap-anywhere">{valueText}</span>
              <ChevronRightIcon
                aria-hidden="true"
                className={cn("size-3 shrink-0 text-foreground-subtlest", expanded && "rotate-90")}
              />
            </button>
          ) : (
            <span className="text-ui-base font-medium text-trajectory-reasoning">{valueText}</span>
          )}
          <button
            type="button"
            data-slot="effort-model"
            aria-label={intl.formatMessage(
              { id: "chat.toolbar.model.changeCurrent" },
              { model: modelLabel },
            )}
            aria-haspopup="menu"
            onClick={onOpenModels}
            title={modelLabel}
            className="inline-flex max-w-full items-center gap-0.5 rounded-md px-1 text-ui-sm text-foreground-subtle hover:bg-hover hover:text-foreground focus-visible:bg-selected"
          >
            <span className="min-w-0 truncate">{modelLabel}</span>
            <ChevronRightIcon aria-hidden="true" className="size-3 shrink-0" />
          </button>
        </div>
        {last > 0 && (
          <button
            type="button"
            aria-label={restoreLabel}
            title={restoreLabel}
            disabled={preferred < 0 || preferred === selected}
            className="grid size-6 place-items-center rounded-md text-foreground-subtle hover:bg-hover focus-visible:bg-selected disabled:opacity-40 disabled:hover:bg-transparent"
            onClick={() => choose(preferred, true)}
          >
            <RotateCcwIcon aria-hidden="true" className="size-3.5" />
          </button>
        )}
      </div>
      {last > 0 && (
        <div
          ref={sliderRef}
          role="slider"
          dir="ltr"
          tabIndex={0}
          aria-label={label}
          aria-valuemin={shown < 0 ? 0 : 1}
          aria-valuemax={levels.length}
          aria-valuenow={shown + 1}
          aria-valuetext={valueText}
          className="composer-effort-slider relative flex h-10 cursor-pointer touch-none items-center rounded-full select-none"
          style={{ "--effort-position": `${(100 * Math.max(shown, 0)) / last}%` } as CSSProperties}
          onPointerDown={(event) => {
            if (!event.isPrimary || event.button !== 0 || pointer.current !== null) return;
            event.preventDefault();
            event.currentTarget.focus({ preventScroll: true });
            event.currentTarget.setPointerCapture(event.pointerId);
            pointer.current = event.pointerId;
            setPreviewIndex(indexAt(event));
          }}
          onPointerMove={(event) => {
            if (pointer.current === event.pointerId) setPreviewIndex(indexAt(event));
          }}
          onPointerCancel={(event) => {
            if (pointer.current === event.pointerId) cancel();
          }}
          onLostPointerCapture={(event) => {
            if (pointer.current === event.pointerId) cancel();
          }}
          onPointerUp={(event) => {
            if (pointer.current !== event.pointerId) return;
            const index = indexAt(event);
            cancel();
            choose(index, true);
          }}
          onKeyDown={(event) => {
            if (event.altKey || event.ctrlKey || event.metaKey || pointer.current !== null) return;
            let next: number;
            switch (event.key) {
              case "ArrowRight":
              case "ArrowUp":
                next = Math.min(last, selected + 1);
                break;
              case "ArrowLeft":
              case "ArrowDown":
                next = Math.max(0, selected - 1);
                break;
              case "Home":
                next = 0;
                break;
              case "End":
                next = last;
                break;
              default:
                return;
            }
            event.preventDefault();
            choose(next, false);
          }}
        >
          <span
            data-slot="effort-track"
            aria-hidden="true"
            className="composer-effort-track pointer-events-none absolute inset-x-0 h-5 overflow-hidden rounded-full"
          >
            {shown >= 0 && (
              <span
                data-slot="effort-fill"
                className="composer-effort-fill absolute inset-y-0 left-0"
              />
            )}
            <span className="composer-effort-stops absolute inset-y-0 flex items-center justify-between">
              {levels.map(({ value }, index) => (
                <span
                  key={value}
                  data-slot="effort-stop"
                  data-reached={index <= shown || undefined}
                  className="composer-effort-stop shrink-0 rounded-full"
                />
              ))}
            </span>
          </span>
          <span
            ref={travel}
            aria-hidden="true"
            className="composer-effort-travel pointer-events-none absolute"
          >
            {shown >= 0 && (
              <span
                data-slot="effort-thumb"
                className="composer-effort-thumb absolute rounded-full"
              />
            )}
          </span>
        </div>
      )}
      {(expanded || last === 0) && (
        <div
          id={listId}
          role="group"
          aria-label={label}
          className="grid max-h-48 gap-0.5 overflow-y-auto border-t border-border py-1"
        >
          {levels.map(({ value, label: name }, index) => (
            <button
              key={value}
              type="button"
              aria-pressed={index === selected}
              data-testid={testId(TID_CHAT_THOUGHT_LEVEL_SELECT_ITEM, value)}
              className="flex min-h-7 items-center justify-between gap-2 rounded-md px-2 text-left text-ui-base hover:bg-menu-hover focus-visible:bg-menu-hover"
              onClick={() => choose(index, true)}
            >
              <span className="min-w-0 wrap-anywhere">{name}</span>
              {index === selected && (
                <CheckIcon
                  aria-hidden="true"
                  className="size-3.5 shrink-0 text-trajectory-reasoning"
                />
              )}
            </button>
          ))}
        </div>
      )}
    </>
  );
}
