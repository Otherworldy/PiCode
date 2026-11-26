import { memo, useMemo } from "react";
import { ActivityIcon, BotIcon, CpuIcon, SquareTerminalIcon } from "lucide-react";
import { TID_V4_COMPOSER_BACKGROUND_WORK_TRIGGER } from "@picode/shared";
import type { BackgroundWorkSummary } from "@picode/shared/picode-protocol-v4";
import { Button } from "@/components/ui/button.js";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import {
  getNativeProcessWorkAdditionalCount,
  isNativeProcessWork,
} from "@/v4/nativeProcessWork.js";

interface ComposerBackgroundWorkCounts {
  bashCount: number;
  processCount: number;
  subagentCount: number;
  totalCount: number;
}

function getComposerBackgroundWorkCounts(
  backgroundWorks: readonly BackgroundWorkSummary[],
  runningSubagentCount = 0,
): ComposerBackgroundWorkCounts {
  let bashCount = 0;
  let processCount = 0;
  for (const work of backgroundWorks) {
    if (work.status !== "running") continue;
    if (work.kind !== "bash") continue;
    // 原生插件进程没有终端输出，计成终端会让这个入口的语义和点击结果都不对。
    // 快照被截断时行数小于真实运行数，溢出量由宿主放在首行，必须一并计入。
    if (isNativeProcessWork(work)) processCount += 1 + getNativeProcessWorkAdditionalCount(work);
    else bashCount += 1;
  }
  const subagentCount = Math.max(0, runningSubagentCount);
  return {
    bashCount,
    processCount,
    subagentCount,
    totalCount: bashCount + processCount + subagentCount,
  };
}

interface ConversationBackgroundWorkTriggerProps {
  backgroundWorks: readonly BackgroundWorkSummary[];
  runningSubagentCount?: number;
  onOpen?: () => void;
}

function ConversationBackgroundWorkTriggerImpl({
  backgroundWorks,
  runningSubagentCount = 0,
  onOpen,
}: ConversationBackgroundWorkTriggerProps) {
  const { intl } = useZCodeIntl();
  const counts = useMemo(
    () => getComposerBackgroundWorkCounts(backgroundWorks, runningSubagentCount),
    [backgroundWorks, runningSubagentCount],
  );

  if (!onOpen || counts.totalCount === 0) return null;

  // 恰好一类时用该类文案，否则混合：两类两两组合各写一句会堆出同义 tooltip，
  // 而 badge 的作用只是「有实时活动，点开看」，不承担精确枚举。
  const activeKindCount = [counts.bashCount, counts.processCount, counts.subagentCount].filter(
    (count) => count > 0,
  ).length;
  const tooltip = intl.formatMessage({
    id:
      activeKindCount > 1
        ? "chat.composer.backgroundWorks.tooltipMixed"
        : counts.bashCount > 0
          ? "chat.composer.backgroundWorks.tooltipTerminal"
          : counts.processCount > 0
            ? "chat.composer.backgroundWorks.tooltipProcess"
            : "chat.composer.backgroundWorks.tooltipAgent",
  });
  const ariaLabel = intl.formatMessage(
    { id: "chat.composer.backgroundWorks.ariaLabel" },
    {
      bashCount: String(counts.bashCount),
      processCount: String(counts.processCount),
      subagentCount: String(counts.subagentCount),
      count: String(counts.totalCount),
    },
  );

  return (
    <ControlHintTooltip title={tooltip}>
      <Button
        type="button"
        variant="ghost"
        size="default"
        data-testid={TID_V4_COMPOSER_BACKGROUND_WORK_TRIGGER}
        data-background-bash-count={counts.bashCount}
        data-background-process-count={counts.processCount}
        data-background-subagent-count={counts.subagentCount}
        data-background-total-count={counts.totalCount}
        aria-label={ariaLabel}
        onClick={onOpen}
        className="rounded-lg px-1.5 text-ui-base text-[var(--color-foreground-subtle)] tabular-nums"
      >
        <span
          data-composer-background-layout="typed"
          className="inline-flex items-center gap-1 @max-[480px]/composer:hidden"
          aria-hidden
        >
          {counts.bashCount > 0 ? (
            <span className="inline-flex items-center gap-0.5">
              <SquareTerminalIcon className="size-3.5" />
              <span>{counts.bashCount}</span>
            </span>
          ) : null}
          {counts.processCount > 0 ? (
            <span
              className="inline-flex items-center gap-0.5"
              data-composer-background-kind="process"
            >
              <CpuIcon className="size-3.5" />
              <span>{counts.processCount}</span>
            </span>
          ) : null}
          {counts.subagentCount > 0 ? (
            <span className="inline-flex items-center gap-0.5">
              <BotIcon className="size-3.5" />
              <span>{counts.subagentCount}</span>
            </span>
          ) : null}
        </span>
        <span
          data-composer-background-layout="compact"
          className="hidden items-center gap-0.5 @max-[480px]/composer:inline-flex"
          aria-hidden
        >
          <ActivityIcon className="size-3.5" />
          <span>{counts.totalCount}</span>
        </span>
      </Button>
    </ControlHintTooltip>
  );
}

export const ConversationBackgroundWorkTrigger = memo(ConversationBackgroundWorkTriggerImpl);
