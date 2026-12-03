import { useEffect, useState } from "react";
import { formatBackgroundTaskElapsedLabel } from "@/BackgroundTaskElapsedLabel.js";
import { cn } from "@/components/lib/utils.js";
import { TodoStepGlyph, type TodoStepStatus } from "@/components/TodoStepGlyph.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import type { NativePluginUiNode } from "../contract.js";
import {
  evaluateWhen,
  resolveBindable,
  resolveBindableString,
  resolveButtonParams,
  type PluginUiBindingScope,
} from "../domain/binding.js";
import { isTrustedGesture } from "../domain/gesture.js";
import { NativePluginUiButton } from "./NativePluginUiButton.js";
import { NativePluginUiCollapsible } from "./NativePluginUiCollapsible.js";
import { NativePluginUiForm } from "./NativePluginUiForm.js";
import {
  ALIGN_CLASS,
  CLAMP_CLASS,
  DENSITY_CLASS,
  GAP_CLASS,
  ICON_TONE_CLASS,
  JUSTIFY_CLASS,
  LIST_GAP_CLASS,
  STATUS_TONE_CLASS,
  TEXT_SIZE_CLASS,
  TEXT_TONE_CLASS,
  TEXT_WEIGHT_CLASS,
} from "./nativePluginUiNodeClasses.js";
import { PluginLogStreamView } from "./PluginLogStreamView.js";
import { PluginUiIcon } from "./PluginUiIcon.js";
import type { NativePluginUiRuntime } from "./nativePluginUiRuntime.js";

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
  collapsibleStorageKey,
}: {
  bindingScope?: PluginUiBindingScope;
  node: NativePluginUiNode;
  runtime: NativePluginUiRuntime;
  collapsibleStorageKey?: string;
}) {
  const { locale } = useZCodeIntl();
  if (!evaluateWhen(node.when, bindingScope)) {
    return null;
  }

  switch (node.type) {
    case "text": {
      const tone = node.tone ?? "default";
      const size = node.size ?? (tone === "mono" || tone === "subtle" ? "sm" : "base");
      const strikethrough =
        node.strikethrough !== undefined
          ? Boolean(resolveBindable(node.strikethrough, bindingScope))
          : false;
      const className = cn(
        "min-w-0 whitespace-pre-wrap break-words",
        TEXT_SIZE_CLASS[size],
        TEXT_TONE_CLASS[tone],
        node.weight ? TEXT_WEIGHT_CLASS[node.weight] : "",
        node.clamp ? CLAMP_CLASS[node.clamp] : "",
        strikethrough && "text-foreground-subtlest line-through",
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
    case "stepGlyph": {
      const rawStatus = resolveBindableString(node.status, bindingScope);
      const status: TodoStepStatus =
        rawStatus === "completed" ||
        rawStatus === "in_progress" ||
        rawStatus === "inProgress" ||
        rawStatus === "pending"
          ? rawStatus
          : "pending";
      return <TodoStepGlyph className="mt-0.5" status={status} />;
    }
    case "collapsible": {
      return (
        <NativePluginUiCollapsible
          body={
            <NativePluginUiNodeView
              bindingScope={bindingScope}
              node={node.body}
              runtime={runtime}
            />
          }
          defaultOpen={node.defaultOpen}
          header={
            <NativePluginUiNodeView
              bindingScope={bindingScope}
              node={node.header}
              runtime={runtime}
            />
          }
          key={collapsibleStorageKey}
          storageKey={collapsibleStorageKey}
          variant={node.variant}
        />
      );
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
      return <NativePluginUiForm bindingScope={bindingScope} node={node} runtime={runtime} />;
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
