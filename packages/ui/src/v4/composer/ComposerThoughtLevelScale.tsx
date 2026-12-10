import { useRef, useState, type CSSProperties, type PointerEvent, type RefObject } from "react";
import { BoxIcon, ChevronRightIcon, RotateCcwIcon, ZapIcon } from "lucide-react";
import { Button } from "@/components/ui/button.js";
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
  const last = levels.length - 1;
  const onlyLevel = levels.length === 1 ? levels[0] : undefined;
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
      <div className="px-4 pt-2">
        <div className="flex min-h-6 items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-ui-sm text-foreground-subtle">
            <ZapIcon
              data-slot="effort-lightning"
              aria-hidden="true"
              className="size-3.5 shrink-0 fill-current text-trajectory-reasoning"
            />
            {label}
          </span>
          {last > 0 && (
            <button
              type="button"
              aria-label={restoreLabel}
              title={restoreLabel}
              disabled={preferred < 0 || preferred === selected}
              className="-mr-1 grid size-7 place-items-center rounded-md text-foreground-subtle hover:bg-hover focus-visible:bg-selected disabled:opacity-40 disabled:hover:bg-transparent"
              onClick={() => choose(preferred, true)}
            >
              <RotateCcwIcon aria-hidden="true" className="size-3.5" />
            </button>
          )}
        </div>
        {onlyLevel && selected < 0 ? (
          <Button
            type="button"
            variant="outline"
            data-slot="effort-apply-single"
            value={onlyLevel.value}
            className="mb-2 h-auto min-h-7 max-w-full wrap-anywhere whitespace-normal focus-visible:bg-selected"
            onClick={() => choose(0, true)}
          >
            {intl.formatMessage(
              { id: "chat.toolbar.thoughtLevel.applySingle" },
              { level: onlyLevel.label },
            )}
          </Button>
        ) : (
          <p
            data-slot="effort-value"
            className="wrap-anywhere font-mono text-ui-lg font-medium text-foreground"
          >
            {valueText}
          </p>
        )}
      </div>
      {last > 0 && (
        <div
          ref={sliderRef}
          role="slider"
          dir="ltr"
          tabIndex={0}
          aria-label={label}
          title={shortcutLabel ? `${label} (${shortcutLabel})` : label}
          aria-valuemin={shown < 0 ? 0 : 1}
          aria-valuemax={levels.length}
          aria-valuenow={shown + 1}
          aria-valuetext={valueText}
          className="composer-effort-slider relative mx-4 flex h-11 cursor-pointer touch-none items-center rounded-lg select-none"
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
                  data-value={value}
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
        className="flex min-h-9 w-full min-w-0 shrink-0 items-center gap-2 border-t border-border px-4 text-left text-ui-sm text-foreground-subtle hover:bg-menu-hover hover:text-foreground focus-visible:bg-selected"
      >
        <BoxIcon aria-hidden="true" className="size-3.5 shrink-0" />
        <span className="min-w-0 flex-1 truncate py-1 font-mono">{modelLabel}</span>
        <ChevronRightIcon aria-hidden="true" className="size-3.5 shrink-0" />
      </button>
    </>
  );
}
