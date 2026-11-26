import { WrenchIcon } from "lucide-react";
import { useCallback } from "react";
import {
  PluginSectionHost,
  resolvePluginToolLabel,
  useOptionalPluginGuiDirectory,
} from "@/native-plugin-gui/index.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { ToolLayout } from "@/ToolCallBlocks/ToolLayout.js";
import type { ToolCallBlockRenderContext } from "@/ToolCallBlocks/shared.js";
import { summarizeUnknownToolInput } from "./fallback-summary.js";

const PLUGIN_TOOL_ICON = <WrenchIcon className="size-4 shrink-0 text-foreground-subtle" />;

function formatPluginToolKindLabel(rawKind: string): string {
  const words = rawKind.trim().replace(/[_-]+/gu, " ").replace(/\s+/gu, " ");
  if (!words) return rawKind;
  return words[0]!.toUpperCase() + words.slice(1);
}

/**
 * 自定义 `session.tool.renderer` 宿主包装：始终沿用 PiCode 标准 `<ToolLayout>`
 * 折叠单行摘要与步骤计时，仅将插件表面放在展开区内部，防止全局/巨型卡片破坏对话流节奏。
 */
export function CustomPluginToolCallBlock({
  context,
  sessionId,
}: {
  context: ToolCallBlockRenderContext;
  sessionId?: string;
}) {
  const { intl, locale } = useZCodeIntl();
  const pluginGuiDir = useOptionalPluginGuiDirectory();
  const { toolCall } = context.toolCallNode;
  const localizedLabel = resolvePluginToolLabel(
    pluginGuiDir?.toolLabels,
    toolCall.toolName ?? toolCall.kind,
    locale,
  );
  const kindLabel = localizedLabel ?? formatPluginToolKindLabel(toolCall.kind);
  const summary = summarizeUnknownToolInput(toolCall.input);
  const titled = typeof toolCall.title === "string" ? toolCall.title.trim() : "";
  const primary = summary ?? (titled || intl.formatMessage({ id: "chat.toolCall.toolCall" }));

  const renderContent = useCallback(
    () => (
      <div className="mb-2 rounded-xl border border-border bg-panel px-4 py-3">
        <PluginSectionHost
          appearance="inline"
          frozenContext={{
            toolCallId: toolCall.toolId,
            ...(toolCall.toolName ? { toolName: toolCall.toolName } : {}),
          }}
          sessionId={sessionId}
          slot="session.tool.renderer"
          toolName={toolCall.toolName ?? undefined}
        />
      </div>
    ),
    [sessionId, toolCall.toolId, toolCall.toolName],
  );

  return (
    <ToolLayout
      toolId={toolCall.toolId}
      icon={PLUGIN_TOOL_ICON}
      showIcon={context.showIcon !== false}
      canToggle={context.canToggle ?? true}
      forceOpen={context.forceOpen ?? false}
      kindLabel={context.kindLabelOverride ?? kindLabel}
      sourceLabel={context.sourceLabel}
      primaryText={<span className="truncate">{primary}</span>}
      secondaryText={toolCall.status === "failed" ? undefined : context.statusLabel}
      statusLabel={toolCall.status === "failed" ? context.statusLabel : undefined}
      statusTooltip={toolCall.status === "failed" ? (toolCall.error ?? context.errorText) : undefined}
      showFailureStatus={toolCall.status === "failed"}
      isRunning={context.isRunning}
      title={primary}
      renderContent={renderContent}
    />
  );
}
