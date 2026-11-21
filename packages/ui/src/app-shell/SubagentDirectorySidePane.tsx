import { memo, useEffect, useMemo, useState } from "react";
import type { ZCodeSessionEndedSubagent } from "@picode/shared";
import type { RunningSubagentSummary } from "@picode/shared/picode-protocol-v4";
import {
  BanIcon,
  CheckCircle2Icon,
  CircleAlertIcon,
  CircleDashedIcon,
  LoaderCircleIcon,
  PauseCircleIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { useSessionSubagents } from "@/hooks/useSessionSubagents.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import type {
  OpenScopedSubagentSideTabRequest,
  SubagentDirectorySidePaneTab,
} from "@/lib/workspaceSidePane.js";
import { formatTaskRelativeTime } from "@/lib/taskListItemPresentation.js";
import { subagentDisplayTitle } from "@/lib/subagentDisplayName.js";
import type { PaneWorkspaceScope } from "@/v4/paneLayoutStore.js";
import type { SessionLease } from "@/v4/sessionDataLayer.js";
import { V4PaneConversationProvider, useV4Conversation } from "@/v4/V4ConversationContext.js";
import { useConversationProjection } from "@/v4/useConversationProjection.js";

type DirectoryItem = RunningSubagentSummary | ZCodeSessionEndedSubagent;

const EMPTY_RUNNING: readonly RunningSubagentSummary[] = [];

function buildSubagentDirectoryOpenRequest(
  tab: SubagentDirectorySidePaneTab,
  endpoint: PaneWorkspaceScope,
  item: DirectoryItem,
): OpenScopedSubagentSideTabRequest {
  return {
    ...endpoint,
    rootSessionId: tab.rootSessionId,
    parentSessionId: tab.parentSessionId,
    childSessionId: item.childSessionId,
    subagentType: item.subagentType,
    // 标题存原样的 wire 名或任务标题，翻译只在渲染时做。
    title: item.title,
  };
}

function StatusIcon({ status }: { status: DirectoryItem["status"] }) {
  const className = "size-4 shrink-0";
  switch (status) {
    case "running":
      return <LoaderCircleIcon aria-hidden className={`${className} animate-spin`} />;
    case "waiting":
    case "blocked":
      return <PauseCircleIcon aria-hidden className={className} />;
    case "success":
      return <CheckCircle2Icon aria-hidden className={className} />;
    case "failed":
      return <CircleAlertIcon aria-hidden className={className} />;
    case "cancelled":
      return <BanIcon aria-hidden className={className} />;
    case "lost":
      return <CircleDashedIcon aria-hidden className={className} />;
  }
}

const DirectoryRow = memo(function DirectoryRow({
  item,
  onOpen,
}: {
  item: DirectoryItem;
  onOpen: (item: DirectoryItem) => void;
}) {
  const { intl } = useZCodeIntl();
  const timestamp = "endedAt" in item ? item.endedAt : item.startedAt;
  return (
    <button
      type="button"
      className="flex w-full min-w-0 items-start gap-3 rounded-lg px-3 py-2.5 text-left text-ui-base transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused"
      onClick={() => onOpen(item)}
    >
      <span className="mt-0.5 text-foreground-subtle">
        <StatusIcon status={item.status} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate font-medium text-foreground">
            {subagentDisplayTitle(item.title, intl.formatMessage)}
          </span>
          <span className="shrink-0 text-ui-sm text-foreground-subtlest">
            {intl.formatMessage({ id: `subagentDirectory.status.${item.status}` })}
          </span>
        </span>
        {item.summary ? (
          <span className="mt-0.5 block truncate text-ui-sm text-foreground-subtle">
            {item.summary}
          </span>
        ) : null}
      </span>
      {timestamp ? (
        <span className="shrink-0 text-ui-sm text-foreground-subtlest">
          {formatTaskRelativeTime(timestamp, intl)}
        </span>
      ) : null}
    </button>
  );
});

export const SubagentDirectorySidePane = memo(function SubagentDirectorySidePane({
  tab,
  onOpenSubagentSession,
}: {
  tab: SubagentDirectorySidePaneTab;
  onOpenSubagentSession: (request: OpenScopedSubagentSideTabRequest) => void;
}) {
  const { intl } = useZCodeIntl();
  const workspaceIdentity = tab.workspaceIdentity?.trim();
  const scope = useMemo<PaneWorkspaceScope>(
    () => ({
      workspacePath: tab.workspacePath,
      ...(workspaceIdentity ? { workspaceIdentity } : {}),
      ...(tab.remoteSessionId ? { remoteSessionId: tab.remoteSessionId } : {}),
    }),
    [tab.remoteSessionId, workspaceIdentity, tab.workspacePath],
  );
  return (
    <div className="flex size-full min-h-0 flex-col bg-background">
      <div className="border-b border-border px-4 py-3">
        <h2 className="text-ui-base font-semibold text-foreground">
          {intl.formatMessage({ id: "subagentDirectory.title" })}
        </h2>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-3">
        <V4PaneConversationProvider
          scope={scope}
          endpointUnavailable={
            <p role="status" className="px-3 py-3 text-ui-base text-foreground-subtlest">
              {intl.formatMessage({ id: "subagentDirectory.connectionUnavailable" })}
            </p>
          }
        >
          <SubagentDirectoryContents tab={tab} onOpenSubagentSession={onOpenSubagentSession} />
        </V4PaneConversationProvider>
      </div>
    </div>
  );
});

const SubagentDirectoryContents = memo(function SubagentDirectoryContents({
  tab,
  onOpenSubagentSession,
}: {
  tab: SubagentDirectorySidePaneTab;
  onOpenSubagentSession: (request: OpenScopedSubagentSideTabRequest) => void;
}) {
  const { intl } = useZCodeIntl();
  const { layer, paneScope } = useV4Conversation();
  const [acquired, setAcquired] = useState<{ layer: typeof layer; lease: SessionLease } | null>(
    null,
  );
  // 切换时旧 lease 要到 effect cleanup 才释放，不能用它的快照开启新父会话的查询。
  const lease =
    acquired?.layer === layer && acquired.lease.sessionId === tab.parentSessionId
      ? acquired.lease
      : null;
  const projection = useConversationProjection(lease);
  const subagents = projection.snapshot?.subagents;
  useEffect(() => {
    const nextLease = layer.acquire(tab.parentSessionId);
    setAcquired({ layer, lease: nextLease });
    return () => nextLease.release();
  }, [layer, tab.parentSessionId]);
  const directory = useSessionSubagents({
    endpoint: paneScope,
    lease,
    subscriptionId:
      projection.status === "live" && projection.snapshot ? projection.subscriptionId : null,
    refreshKey: subagents?.revision,
  });
  const running = subagents?.running ?? EMPTY_RUNNING;
  const projectionFailed = projection.status === "error";
  const historyFailed = subagents?.historyReadFailed && !directory.loading;
  const retry = () => {
    if (projectionFailed) return lease?.store.retry();
    return historyFailed ? directory.refresh() : directory.retry();
  };
  const handleOpen = (item: DirectoryItem) => {
    if (paneScope) onOpenSubagentSession(buildSubagentDirectoryOpenRequest(tab, paneScope, item));
  };

  return (
    <>
      <section>
        <h3 className="px-3 pb-1.5 text-ui-sm font-medium text-foreground-subtlest">
          {intl.formatMessage({ id: "subagentDirectory.running" })} · {running.length}
        </h3>
        {running.length > 0 ? (
          running.map((item) => (
            <DirectoryRow key={item.childSessionId} item={item} onOpen={handleOpen} />
          ))
        ) : (
          <p className="px-3 py-3 text-ui-base text-foreground-subtlest">
            {intl.formatMessage({ id: "subagentDirectory.runningEmpty" })}
          </p>
        )}
      </section>

      <section className="mt-5">
        <h3 className="px-3 pb-1.5 text-ui-sm font-medium text-foreground-subtlest">
          {intl.formatMessage({ id: "subagentDirectory.ended" })}
          {directory.loaded ? ` · ${directory.ended.total}` : null}
        </h3>
        {directory.ended.items.map((item) => (
          <DirectoryRow key={item.childSessionId} item={item} onOpen={handleOpen} />
        ))}
        {directory.ended.nextCursor ? (
          <div className="px-3 pt-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={directory.loading}
              onClick={() => void directory.loadMore()}
            >
              {intl.formatMessage({ id: "subagentDirectory.showMore" })}
            </Button>
          </div>
        ) : null}
        {projectionFailed || historyFailed || directory.error !== null ? (
          <div className="flex flex-wrap items-center gap-2 px-3 py-2">
            <p role="alert" className="text-ui-sm text-[var(--color-danger)]">
              {intl.formatMessage({ id: "subagentDirectory.loadFailed" })}
            </p>
            <Button type="button" variant="ghost" size="sm" onClick={() => void retry()}>
              {intl.formatMessage({ id: "common.retry" })}
            </Button>
          </div>
        ) : directory.loading ? (
          <p role="status" className="px-3 py-3 text-ui-base text-foreground-subtlest">
            {intl.formatMessage({ id: "subagentDirectory.loading" })}
          </p>
        ) : directory.loaded && directory.ended.total === 0 ? (
          <p className="px-3 py-3 text-ui-base text-foreground-subtlest">
            {intl.formatMessage({ id: "subagentDirectory.endedEmpty" })}
          </p>
        ) : null}
      </section>
    </>
  );
});
