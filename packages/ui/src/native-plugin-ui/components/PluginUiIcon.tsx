import {
  ActivityIcon,
  AlertCircleIcon,
  CheckCircle2Icon,
  ChevronRightIcon,
  ClockIcon,
  CpuIcon,
  FileTextIcon,
  LayoutTemplateIcon,
  LightbulbIcon,
  ListChecksIcon,
  PlayIcon,
  PuzzleIcon,
  RefreshCwIcon,
  SquareIcon,
  SquareTerminalIcon,
  TargetIcon,
  Trash2Icon,
  type LucideIcon,
} from "lucide-react";
import type { PluginUiIconName } from "@picode/plugin-sdk";
import { cn } from "@/components/lib/utils.js";

const ICON_MAP: Record<PluginUiIconName, LucideIcon> = {
  activity: ActivityIcon,
  alert: AlertCircleIcon,
  check: CheckCircle2Icon,
  chevronRight: ChevronRightIcon,
  clock: ClockIcon,
  cpu: CpuIcon,
  layout: LayoutTemplateIcon,
  lightbulb: LightbulbIcon,
  listChecks: ListChecksIcon,
  logs: FileTextIcon,
  play: PlayIcon,
  refresh: RefreshCwIcon,
  stop: SquareIcon,
  target: TargetIcon,
  terminal: SquareTerminalIcon,
  trash: Trash2Icon,
};

const ICON_ALIASES: Record<string, PluginUiIconName> = {
  "layout-template": "layout",
  "list-checks": "listChecks",
  "chevron-right": "chevronRight",
};

export function PluginUiIcon({
  className,
  fallback = "puzzle",
  name,
}: {
  name?: string;
  fallback?: "puzzle" | "terminal";
  className?: string;
}) {
  const canonical = name ? (ICON_ALIASES[name] ?? name) : undefined;
  const Icon =
    (canonical && Object.prototype.hasOwnProperty.call(ICON_MAP, canonical)
      ? ICON_MAP[canonical as PluginUiIconName]
      : undefined) ?? (fallback === "terminal" ? SquareTerminalIcon : PuzzleIcon);
  return <Icon aria-hidden className={cn("size-4 shrink-0", canonical === "stop" && "fill-current", className)} />;
}
