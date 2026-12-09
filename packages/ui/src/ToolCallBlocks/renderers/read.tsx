import { ImageIcon, SearchIcon } from "lucide-react";
import { useCallback, useContext, useMemo, useRef } from "react";
import { ReadChipThumbnail } from "./ReadChipThumbnail.js";
import { ReadImageContext } from "./readImageContext.js";
import { FileDisplayIcon } from "@/lib/fileDisplay.js";
import { buildReadSummary, type ReadSummary } from "./readSummary.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { ToolLayout } from "../ToolLayout.js";
import { ToolSnapshotFieldNotice } from "@/ToolCallBlocks/ToolSnapshotFieldNotice.js";
import type { ToolCallBlockRenderContext } from "../shared.js";
import { renderFilePath } from "../shared.js";

const READ_TOOL_ICON = <SearchIcon className="size-4 shrink-0 text-foreground-subtle" />;

export function ReadFileChip({
  summary,
  clickable,
  onClick,
  toolId,
}: {
  summary: ReadSummary;
  clickable: boolean;
  onClick?: () => void;
  toolId?: string;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const queue = useContext(ReadImageContext)?.queue;
  // 关闭缩略图只移除图片预览，文件名仍配原有类型图标；两种模式都不显示图片路径。
  const title = summary.isImageFile ? undefined : summary.path;
  const content =
    summary.isImageFile && queue ? (
      clickable && summary.imageSource && toolId ? (
        <ReadChipThumbnail
          button={button}
          queue={queue}
          path={summary.imageSource.path}
          toolId={toolId}
        />
      ) : (
        <ImageIcon aria-hidden="true" className="size-4 shrink-0" />
      )
    ) : (
      <>
        <FileDisplayIcon src={summary.fileIconSrc} size={16} className="size-4 shrink-0" />
        <span className="min-w-0 truncate">{summary.fileName}</span>
      </>
    );
  if (!clickable) {
    return (
      <span
        className="inline-flex min-w-0 max-w-full items-center gap-1.5 text-foreground-subtle"
        title={title}
      >
        {content}
      </span>
    );
  }
  return (
    <button
      ref={button}
      type="button"
      className="inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1.5 text-foreground-subtle hover:underline focus-visible:outline-ring"
      title={title}
      aria-label={summary.fileName}
      onKeyDown={(event) => {
        if (summary.isImageFile && (event.key === "Enter" || event.key === " "))
          event.stopPropagation();
      }}
      onMouseDown={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      onClick={(event) => {
        event.stopPropagation();
        onClick?.();
      }}
    >
      {content}
    </button>
  );
}

export function ReadToolCallBlock(context: ToolCallBlockRenderContext) {
  const { intl } = useZCodeIntl();
  const { toolCallNode, isRunning, statusLabel, errorText, onOpenCodeViewer } = context;
  const { toolCall } = toolCallNode;
  const binding = useContext(ReadImageContext);
  const scope = onOpenCodeViewer ? binding?.scope : undefined;
  const summary = useMemo(() => buildReadSummary(toolCall, scope), [scope, toolCall]);
  const canOpenPreview = summary?.entryType === "file" && Boolean(onOpenCodeViewer);
  const openFilePreview = useCallback(() => {
    if (!summary || summary.entryType !== "file" || !onOpenCodeViewer) {
      return;
    }

    onOpenCodeViewer(
      summary.imageSource ?? {
        type: "file",
        title: summary.fileName,
        path: summary.path,
      },
    );
  }, [onOpenCodeViewer, summary]);
  const primaryText = useMemo(
    () =>
      summary ? (
        <ReadFileChip
          summary={summary}
          clickable={canOpenPreview}
          onClick={openFilePreview}
          toolId={toolCall.toolId}
        />
      ) : (
        (toolCall.title ?? toolCall.kind ?? intl.formatMessage({ id: "chat.toolCall.read.read" }))
      ),
    [
      canOpenPreview,
      intl,
      openFilePreview,
      summary,
      toolCall.kind,
      toolCall.title,
      toolCall.toolId,
    ],
  );

  return (
    <>
      <ToolLayout
        toolId={toolCall.toolId}
        icon={READ_TOOL_ICON}
        showIcon={context.showIcon !== false}
        canToggle={false}
        kindLabel={intl.formatMessage({
          id: isRunning ? "chat.toolCall.read.reading" : "chat.toolCall.kind.read",
        })}
        sourceLabel={context.sourceLabel}
        primaryText={primaryText}
        prioritizePrimaryText
        secondaryText={summary ? renderFilePath(summary.filePath) : undefined}
        statusLabel={statusLabel}
        statusTooltip={toolCall.status === "failed" ? errorText : undefined}
        showFailureStatus={toolCall.status === "failed"}
        isRunning={isRunning}
        title={summary?.isImageFile ? undefined : toolCall.title}
        content={null}
      />
      <ToolSnapshotFieldNotice
        refs={toolCall.snapshotRefs ?? []}
        onLoadFullToolCallFields={
          context.onLoadFullToolCallFields
            ? () => context.onLoadFullToolCallFields?.(toolCall.toolId)
            : undefined
        }
      />

      {/* <pre className="px-4 py-3 rounded-xl bg-surface text-ui-xs mt-1 text-foreground-subtle max-h-50 overflow-auto">
        {JSON.stringify(toolCall, null, 2)}
      </pre> */}
    </>
  );
}
