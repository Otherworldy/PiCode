import type {
  PluginUiGapSize,
  PluginUiLayoutAlign,
  PluginUiLayoutDensity,
  PluginUiLayoutJustify,
  PluginUiTextSize,
  PluginUiTextTone,
  PluginUiTextWeight,
} from "@picode/plugin-sdk";
import type { NativePluginUiStatusTone } from "../contract.js";

export const STATUS_TONE_CLASS: Record<NativePluginUiStatusTone, string> = {
  neutral: "border-border bg-surface text-foreground-subtle",
  info: "border-border bg-accent text-foreground",
  success: "border-success/40 bg-success/10 text-success",
  warning: "border-warning/40 bg-warning/10 text-warning",
  danger: "border-destructive/40 bg-destructive/10 text-destructive",
};

export const ICON_TONE_CLASS: Record<
  "default" | "subtle" | "subtlest" | NativePluginUiStatusTone,
  string
> = {
  default: "text-foreground",
  subtle: "text-foreground-subtle",
  subtlest: "text-foreground-subtlest",
  neutral: "text-foreground-subtle",
  info: "text-foreground",
  success: "text-success",
  warning: "text-warning",
  danger: "text-destructive",
};

export const TEXT_TONE_CLASS: Record<PluginUiTextTone, string> = {
  default: "leading-5 text-foreground",
  subtle: "text-foreground-subtle",
  subtlest: "text-foreground-subtlest",
  mono: "font-mono text-foreground",
};

export const TEXT_SIZE_CLASS: Record<PluginUiTextSize, string> = {
  sm: "text-ui-sm",
  base: "text-ui-base",
};

export const TEXT_WEIGHT_CLASS: Record<PluginUiTextWeight, string> = {
  normal: "font-normal",
  medium: "font-medium",
};

export const CLAMP_CLASS: Record<1 | 2 | 3, string> = {
  1: "line-clamp-1",
  2: "line-clamp-2",
  3: "line-clamp-3",
};

export const GAP_CLASS: Record<PluginUiGapSize, string> = {
  none: "gap-0",
  xs: "gap-1",
  sm: "gap-2",
  md: "gap-3",
};

export const LIST_GAP_CLASS: Record<"none" | "xs" | "sm", string> = {
  none: "gap-0",
  xs: "gap-1",
  sm: "gap-1.5",
};

export const JUSTIFY_CLASS: Record<PluginUiLayoutJustify, string> = {
  start: "justify-start",
  between: "justify-between",
  end: "justify-end",
};

export const ALIGN_CLASS: Record<PluginUiLayoutAlign, string> = {
  start: "items-start",
  center: "items-center",
  stretch: "items-stretch",
};

export const DENSITY_CLASS: Record<PluginUiLayoutDensity, string> = {
  default: "",
  compact: "px-1 py-0.5",
  header: "h-8 shrink-0 px-2",
  item: "rounded-lg px-2 py-1.5 transition-colors hover:bg-hover",
  toolbar: "shrink-0 border-b border-border/60 bg-panel px-4 py-2",
};
