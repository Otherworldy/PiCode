import { ArrowDownIcon, Check, Copy, LoaderCircleIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button.js";
import { ScrollFadeViewport } from "@/components/ui/scroll-fade-viewport.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { cn } from "@/components/lib/utils.js";

const DEFAULT_MAX_LINES = 1000;

export interface PluginLogStreamViewProps {
  lines?: readonly string[];
  streamText?: string;
  maxLines?: number;
  presentation?: "card" | "panel";
  running?: boolean;
  className?: string;
}

/**
 * 复用终端视觉与字体的有界只读流式日志视图：
 * - `card`（默认）：行内紧凑边框盒；
 * - `panel`：对齐 `BackgroundBashOutputSidePane` 的无框满高面板流样式。
 */
export function PluginLogStreamView({
  lines,
  streamText,
  maxLines = DEFAULT_MAX_LINES,
  presentation = "card",
  running = false,
  className,
}: PluginLogStreamViewProps) {
  const { intl } = useZCodeIntl();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const previousTopRef = useRef(0);
  const [followTail, setFollowTail] = useState(true);
  const [copied, setCopied] = useState(false);

  const boundedLines = useMemo(() => {
    const cap = Math.max(1, Math.min(maxLines, 5000));
    if (streamText !== undefined) {
      const split = streamText.split(/\r?\n/);
      // 移除末尾因 trailing newline 产生的空行，避免多余空白行
      if (split.length > 1 && split[split.length - 1] === "") split.pop();
      return split.slice(-cap);
    }
    return (lines ?? []).slice(-cap);
  }, [lines, maxLines, streamText]);

  const joinedText = useMemo(() => boundedLines.join("\n"), [boundedLines]);

  useLayoutEffect(() => {
    if (!followTail || !scrollRef.current) return;
    scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    previousTopRef.current = scrollRef.current.scrollTop;
  }, [joinedText, followTail]);

  useEffect(() => {
    if (!followTail || !scrollRef.current) return;
    scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [boundedLines, followTail]);

  const handleCopy = () => {
    if (!joinedText || typeof navigator === "undefined" || !navigator.clipboard) return;
    void navigator.clipboard.writeText(joinedText).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      },
      () => undefined,
    );
  };

  if (presentation === "panel") {
    return (
      <div
        className={cn(
          "flex h-full min-h-0 min-w-0 flex-1 flex-col bg-panel text-ui-base text-foreground-subtle",
          className,
        )}
      >
        {running || boundedLines.length > 0 ? (
          <div className="flex shrink-0 items-center justify-between gap-x-3 px-4 pt-2 text-ui-sm">
            {running ? (
              <span className="flex shrink-0 items-center gap-2" role="status">
                <LoaderCircleIcon className="size-3 animate-spin" />
                {intl.formatMessage({ id: "bashOutput.status.running" })}
              </span>
            ) : (
              <span />
            )}
            <Button
              aria-label={intl.formatMessage({
                id: copied ? "pluginUi.native.log.copied" : "pluginUi.native.log.copy",
              })}
              className="h-6 gap-1 px-1.5 text-ui-xs text-foreground-subtle"
              disabled={boundedLines.length === 0}
              onClick={handleCopy}
              size="xs"
              title={intl.formatMessage({
                id: copied ? "pluginUi.native.log.copied" : "pluginUi.native.log.copy",
              })}
              type="button"
              variant="ghost"
            >
              {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
              <span>
                {intl.formatMessage({
                  id: copied ? "pluginUi.native.log.copied" : "pluginUi.native.log.copy",
                })}
              </span>
            </Button>
          </div>
        ) : null}
        <div className="relative min-h-0 flex-1">
          <ScrollFadeViewport
            aria-label={intl.formatMessage({ id: "pluginUi.native.log" })}
            className="h-full overflow-auto px-4 py-3"
            onScroll={(event) => {
              const el = event.currentTarget;
              const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= 8;
              if (followTail && el.scrollTop < previousTopRef.current && !atBottom) {
                setFollowTail(false);
              } else if (!followTail && atBottom) {
                setFollowTail(true);
              }
              previousTopRef.current = el.scrollTop;
            }}
            ref={scrollRef}
            role="log"
            tabIndex={0}
          >
            <pre className="whitespace-pre-wrap break-words font-mono text-ui-base leading-5">
              {joinedText || intl.formatMessage({ id: "bashOutput.empty" })}
            </pre>
          </ScrollFadeViewport>
          {!followTail ? (
            <Button
              aria-label={intl.formatMessage({ id: "chat.scrollToBottom" })}
              className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full bg-card shadow-sm hover:bg-card-selected"
              onClick={() => setFollowTail(true)}
              size="icon"
              title={intl.formatMessage({ id: "chat.scrollToBottom" })}
              type="button"
              variant="outline"
            >
              <ArrowDownIcon className="size-4" />
            </Button>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div
      className={cn(
        "flex min-w-0 flex-col overflow-hidden rounded-lg border border-border bg-surface",
        className,
      )}
    >
      <div className="flex items-center justify-between gap-2 border-b border-border px-2.5 py-1">
        <span className="text-ui-xs font-medium text-foreground-subtle">
          {intl.formatMessage({ id: "pluginUi.native.log" })}
        </span>
        <div className="flex items-center gap-1">
          <Button
            aria-pressed={followTail}
            className="h-6 px-2 text-ui-xs"
            onClick={() => setFollowTail((cur) => !cur)}
            size="xs"
            type="button"
            variant={followTail ? "secondary" : "ghost"}
          >
            {intl.formatMessage({ id: "pluginUi.native.log.follow" })}
          </Button>
          <Button
            className="h-6 gap-1 px-2 text-ui-xs"
            disabled={boundedLines.length === 0}
            onClick={handleCopy}
            size="xs"
            type="button"
            variant="ghost"
          >
            {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
            <span>
              {intl.formatMessage({
                id: copied ? "pluginUi.native.log.copied" : "pluginUi.native.log.copy",
              })}
            </span>
          </Button>
        </div>
      </div>
      <div
        aria-label={intl.formatMessage({ id: "pluginUi.native.log" })}
        className="max-h-56 min-h-16 min-w-0 overflow-auto px-2.5 py-2 font-mono text-ui-sm leading-relaxed text-foreground-subtle"
        onScroll={(event) => {
          const el = event.currentTarget;
          const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 16;
          if (!atBottom && followTail) setFollowTail(false);
          else if (atBottom && !followTail) setFollowTail(true);
        }}
        ref={scrollRef}
        role="log"
      >
        {boundedLines.length === 0 ? (
          <div className="text-ui-sm text-foreground-subtlest">
            {intl.formatMessage({ id: "pluginUi.native.log.empty" })}
          </div>
        ) : (
          boundedLines.map((line, index) => (
            <div className="whitespace-pre-wrap break-all" key={index}>
              {line}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
