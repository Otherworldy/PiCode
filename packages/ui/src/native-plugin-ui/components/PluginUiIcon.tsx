import {
  ActivityIcon,
  AlertCircleIcon,
  CheckCircle2Icon,
  ChevronRightIcon,
  ClockIcon,
  CpuIcon,
  FileTextIcon,
  PlayIcon,
  PuzzleIcon,
  RefreshCwIcon,
  SquareIcon,
  SquareTerminalIcon,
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
  logs: FileTextIcon,
  play: PlayIcon,
  refresh: RefreshCwIcon,
  stop: SquareIcon,
  terminal: SquareTerminalIcon,
  trash: Trash2Icon,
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
  const Icon =
    (name && Object.prototype.hasOwnProperty.call(ICON_MAP, name)
      ? ICON_MAP[name as PluginUiIconName]
      : undefined) ?? (fallback === "terminal" ? SquareTerminalIcon : PuzzleIcon);
  return <Icon aria-hidden className={cn("size-4 shrink-0", name === "stop" && "fill-current", className)} />;
}
