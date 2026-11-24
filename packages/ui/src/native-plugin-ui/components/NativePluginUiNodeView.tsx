import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { cn } from "@/components/lib/utils.js";
import type { NativePluginUiNode, NativePluginUiStatusTone } from "../contract.js";
import { NativePluginUiButton } from "./NativePluginUiButton.js";
import { NativePluginUiForm } from "./NativePluginUiForm.js";
import type { NativePluginUiRuntime } from "./nativePluginUiRuntime.js";

const STATUS_TONE_CLASS: Record<NativePluginUiStatusTone, string> = {
  neutral: "border-border bg-surface text-foreground-subtle",
  info: "border-border bg-accent text-foreground",
  warning: "border-warning/40 bg-warning/10 text-warning",
  danger: "border-destructive/40 bg-destructive/10 text-destructive",
};

/** 只渲染已获批的节点类型；未知结构由宿主校验阶段拒绝，这里不猜渲染方式。 */
export function NativePluginUiNodeView({
  node,
  runtime,
}: {
  node: NativePluginUiNode;
  runtime: NativePluginUiRuntime;
}) {
  const { intl } = useZCodeIntl();
  switch (node.type) {
    case "text":
      return <p className="min-w-0 text-ui-base whitespace-pre-wrap break-words">{node.text}</p>;
    case "status":
      return (
        <span
          className={cn(
            "inline-flex w-fit items-center rounded-md border px-2 py-0.5 text-ui-xs",
            STATUS_TONE_CLASS[node.tone ?? "neutral"],
          )}
        >
          {node.label}
        </span>
      );
    case "list":
      return (
        <ul className="flex min-w-0 list-disc flex-col gap-1 pl-4">
          {node.items.map((item, index) => (
            <li className="min-w-0" key={index}>
              <NativePluginUiNodeView node={item} runtime={runtime} />
            </li>
          ))}
        </ul>
      );
    case "table":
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
                    {column}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {node.rows.map((row, rowIndex) => (
                <tr className="border-b border-border last:border-b-0" key={rowIndex}>
                  {row.map((cell, cellIndex) => (
                    <td className="px-2 py-1 align-top text-foreground" key={cellIndex}>
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case "log":
      return (
        <div
          aria-label={intl.formatMessage({ id: "pluginUi.native.log" })}
          className="max-h-48 min-w-0 overflow-auto rounded-md border border-border bg-surface px-2 py-1.5 font-mono text-ui-sm text-foreground-subtle"
          role="log"
        >
          {node.lines.map((line, index) => (
            <div className="whitespace-pre-wrap break-all" key={index}>
              {line}
            </div>
          ))}
        </div>
      );
    case "form":
      return <NativePluginUiForm node={node} runtime={runtime} />;
    case "button":
      return <NativePluginUiButton action={node.action} runtime={runtime} title={node.title} />;
  }
}
