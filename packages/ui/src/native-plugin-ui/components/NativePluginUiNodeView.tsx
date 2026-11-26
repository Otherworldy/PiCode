import type {
  PluginUiGapSize,
  PluginUiLayoutAlign,
  PluginUiLayoutDensity,
  PluginUiLayoutJustify,
  PluginUiTextSize,
  PluginUiTextTone,
  PluginUiTextWeight,
} from "@picode/plugin-sdk";
import { useEffect, useState } from "react";
import { formatBackgroundTaskElapsedLabel } from "@/BackgroundTaskElapsedLabel.js";
import { cn } from "@/components/lib/utils.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import type { NativePluginUiNode, NativePluginUiStatusTone } from "../contract.js";
import {
  evaluateWhen,
  resolveBindable,
  resolveBindableString,
  resolveButtonParams,
  type PluginUiBindingScope,
} from "../domain/binding.js";
import { isTrustedGesture } from "../domain/gesture.js";
import { NativePluginUiButton } from "./NativePluginUiButton.js";
import { NativePluginUiForm } from "./NativePluginUiForm.js";
import { PluginLogStreamView } from "./PluginLogStreamView.js";
import { PluginUiIcon } from "./PluginUiIcon.js";
import type { NativePluginUiRuntime } from "./nativePluginUiRuntime.js";

const STATUS_TONE_CLASS: Record<NativePluginUiStatusTone, string> = {
  neutral: "border-border bg-surface text-foreground-subtle",
  info: "border-border bg-accent text-foreground",
  success: "border-success/40 bg-success/10 text-success",
  warning: "border-warning/40 bg-warning/10 text-warning",
  danger: "border-destructive/40 bg-destructive/10 text-destructive",
};

const ICON_TONE_CLASS: Record<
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

const TEXT_TONE_CLASS: Record<PluginUiTextTone, string> = {
  default: "leading-5 text-foreground",
  subtle: "text-foreground-subtle",
  subtlest: "text-foreground-subtlest",
  mono: "font-mono text-foreground",
};

const TEXT_SIZE_CLASS: Record<PluginUiTextSize, string> = {
  sm: "text-ui-sm",
  base: "text-ui-base",
};

const TEXT_WEIGHT_CLASS: Record<PluginUiTextWeight, string> = {
  normal: "font-normal",
  medium: "font-medium",
};

const CLAMP_CLASS: Record<1 | 2 | 3, string> = {
  1: "line-clamp-1",
  2: "line-clamp-2",
  3: "line-clamp-3",
};

const GAP_CLASS: Record<PluginUiGapSize, string> = {
  none: "gap-0",
  xs: "gap-1",
  sm: "gap-2",
  md: "gap-3",
};

const LIST_GAP_CLASS: Record<"none" | "xs" | "sm", string> = {
  none: "gap-0",
  xs: "gap-1",
  sm: "gap-1.5",
};

const JUSTIFY_CLASS: Record<PluginUiLayoutJustify, string> = {
  start: "justify-start",
  between: "justify-between",
  end: "justify-end",
};

const ALIGN_CLASS: Record<PluginUiLayoutAlign, string> = {
  start: "items-start",
  center: "items-center",
  stretch: "items-stretch",
};

const DENSITY_CLASS: Record<PluginUiLayoutDensity, string> = {
  default: "",
  compact: "px-1 py-0.5",
  header: "h-8 shrink-0 px-2",
  item: "rounded-lg px-2 py-2 transition-colors hover:bg-hover",
  toolbar: "shrink-0 border-b border-border/60 bg-panel px-4 py-2",
};

function ElapsedSinceText({
  className,
  startedAt,
}: {
  startedAt: number;
  className?: string;
}) {
  const { intl } = useZCodeIntl();
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [startedAt]);

  return (
    <span className={cn("shrink-0 tabular-nums", className)}>
      {formatBackgroundTaskElapsedLabel(Math.max(0, now - startedAt), intl.formatMessage)}
    </span>
  );
}

/** 只渲染已获批的节点类型；未知结构由宿主校验阶段拒绝，这里不猜渲染方式。 */
export function NativePluginUiNodeView({
  bindingScope = {},
  node,
  runtime,
}: {
  bindingScope?: PluginUiBindingScope;
  node: NativePluginUiNode;
  runtime: NativePluginUiRuntime;
}) {
  const { locale } = useZCodeIntl();
  if (!evaluateWhen(node.when, bindingScope)) {
    return null;
  }

  switch (node.type) {
    case "text": {
      const tone = node.tone ?? "default";
      const size = node.size ?? (tone === "mono" || tone === "subtle" ? "sm" : "base");
      const className = cn(
        "min-w-0 whitespace-pre-wrap break-words",
        TEXT_SIZE_CLASS[size],
        TEXT_TONE_CLASS[tone],
        node.weight ? TEXT_WEIGHT_CLASS[node.weight] : "",
        node.clamp ? CLAMP_CLASS[node.clamp] : "",
      );
      if (node.elapsedSince) {
        const startedAt = resolveBindable<unknown>(node.elapsedSince, bindingScope);
        if (typeof startedAt === "number" && Number.isFinite(startedAt)) {
          return <ElapsedSinceText className={className} startedAt={startedAt} />;
        }
      }
      const text =
        node.text !== undefined
          ? resolveBindableString(node.text, bindingScope, locale)
          : "";
      return <p className={className}>{text}</p>;
    }
    case "status":
    case "badge": {
      const label = resolveBindableString(node.label, bindingScope, locale);
      const tone = node.tone ? resolveBindable(node.tone, bindingScope) : "neutral";
      return (
        <span
          className={cn(
            "inline-flex w-fit items-center rounded-md border px-2 py-0.5 text-ui-xs",
            STATUS_TONE_CLASS[tone] ?? STATUS_TONE_CLASS.neutral,
          )}
        >
          {label}
        </span>
      );
    }
    case "icon": {
      const name = resolveBindableString(node.name, bindingScope);
      const toneClass = ICON_TONE_CLASS[node.tone ?? "subtle"];
      return <PluginUiIcon className={cn("mt-0.5 size-4 shrink-0", toneClass)} name={name} />;
    }
    case "row":
    case "column": {
      const isRow = node.type === "row";
      const isInteractive = isRow && Boolean(node.openSurface || node.action);
      const openSurface = isRow && node.openSurface
        ? {
            surfaceId: node.openSurface.surfaceId,
            params: resolveButtonParams(node.openSurface.params, bindingScope),
          }
        : undefined;
      const params = isRow ? resolveButtonParams(node.params, bindingScope) : undefined;
      const activateRow = (trusted: boolean) => {
        if (!isRow || !trusted) return;
        if (node.action && runtime.resolve(node.action).available) {
          runtime.invoke(node.action, { trusted: true, ...(params ? { input: params } : {}) });
        }
        if (openSurface && runtime.openSurface) {
          runtime.openSurface(openSurface.surfaceId, openSurface.params);
        }
      };

      return (
        <div
          className={cn(
            "flex min-w-0",
            isRow ? "flex-row" : "flex-col",
            isRow ? ALIGN_CLASS[node.align ?? "center"] : "",
            !isRow && node.align ? ALIGN_CLASS[node.align] : "",
            node.justify ? JUSTIFY_CLASS[node.justify] : "",
            isRow && node.wrap ? "flex-wrap" : "",
            node.grow ? "flex-1" : "",
            GAP_CLASS[node.gap ?? "sm"],
            node.density ? DENSITY_CLASS[node.density] : "",
            isInteractive &&
              "cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused",
          )}
          onClick={isInteractive ? (event) => activateRow(isTrustedGesture(event)) : undefined}
          onKeyDown={
            isInteractive
              ? (event) => {
                  if (event.target !== event.currentTarget) return;
                  if (event.key !== "Enter" && event.key !== " ") return;
                  event.preventDefault();
                  activateRow(isTrustedGesture(event));
                }
              : undefined
          }
          role={isInteractive ? "button" : undefined}
          tabIndex={isInteractive ? 0 : undefined}
        >
          {node.children.map((child, index) => (
            <NativePluginUiNodeView
              bindingScope={bindingScope}
              key={index}
              node={child}
              runtime={runtime}
            />
          ))}
        </div>
      );
    }
    case "list": {
      const listGapClass = LIST_GAP_CLASS[node.gap ?? "sm"];
      const listDirClass = node.direction === "row" ? "flex-row items-center" : "flex-col";
      const listWrapClass = node.direction === "row" && node.wrap ? "flex-wrap" : "";
      if (node.each && node.template) {
        const items = resolveBindable<unknown>(node.each, bindingScope);
        const arr = Array.isArray(items) ? items : [];
        if (arr.length === 0) {
          return node.emptyText ? (
            <p className="text-ui-sm text-foreground-subtlest">
              {resolveBindableString(node.emptyText, bindingScope, locale)}
            </p>
          ) : null;
        }
        return (
          <div className={cn("flex min-w-0", listDirClass, listWrapClass, listGapClass)}>
            {arr.map((item, index) => (
              <NativePluginUiNodeView
                bindingScope={{ ...bindingScope, item, ...(node.itemAs ? { itemAs: node.itemAs } : {}) }}
                key={index}
                node={node.template!}
                runtime={runtime}
              />
            ))}
          </div>
        );
      }
      return (
        <ul className="flex min-w-0 list-disc flex-col gap-1 pl-4">
          {(node.items ?? []).map((item, index) => (
            <li className="min-w-0" key={index}>
              <NativePluginUiNodeView bindingScope={bindingScope} node={item} runtime={runtime} />
            </li>
          ))}
        </ul>
      );
    }
    case "table": {
      const rows = resolveBindable<unknown>(node.rows, bindingScope);
      const safeRows = Array.isArray(rows) ? rows : [];
      return (
        <div className="min-w-0 overflow-x-auto rounded-md border border-border">
          <table className="w-full border-collapse text-ui-base">
            <thead>
              <tr>
                {node.columns.map((column, index) => (
                  <th
                    className="border-b border-border px-2 py-1 text-left font-medium text-foreground-subtle"
                    key={index}
                    scope="col"
                  >
                    {resolveBindableString(column, bindingScope, locale)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {safeRows.map((row, rowIndex) => (
                <tr className="border-b border-border last:border-b-0" key={rowIndex}>
                  {(Array.isArray(row) ? row : []).map((cell, cellIndex) => (
                    <td className="px-2 py-1 align-top text-foreground" key={cellIndex}>
                      {String(cell ?? "")}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }
    case "log": {
      const streamKey = node.streamId ? resolveBindableString(node.streamId, bindingScope) : undefined;
      const streamText = streamKey && runtime.streams ? runtime.streams[streamKey] : undefined;
      const running = node.running !== undefined ? Boolean(resolveBindable(node.running, bindingScope)) : false;
      return (
        <PluginLogStreamView
          lines={node.lines}
          maxLines={node.maxLines}
          presentation={node.presentation}
          running={running}
          streamText={streamText}
        />
      );
    }
    case "form":
      return <NativePluginUiForm node={node} runtime={runtime} />;
    case "button": {
      const title = resolveBindableString(node.title, bindingScope, locale);
      const active =
        node.active !== undefined ? Boolean(resolveBindable(node.active, bindingScope)) : undefined;
      const disabled = node.disabled !== undefined ? Boolean(resolveBindable(node.disabled, bindingScope)) : undefined;
      const params = resolveButtonParams(node.params, bindingScope);
      const openSurface = node.openSurface
        ? {
            surfaceId: node.openSurface.surfaceId,
            params: resolveButtonParams(node.openSurface.params, bindingScope),
          }
        : undefined;
      return (
        <NativePluginUiButton
          action={node.action}
          active={active}
          disabled={disabled}
          icon={node.icon}
          openSurface={openSurface}
          params={params}
          runtime={runtime}
          size={node.size}
          title={title}
          tone={node.tone}
        />
      );
    }
  }
}
