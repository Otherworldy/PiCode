import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from "react";
import type { ZCodeSessionSubagentsResult } from "@picode/shared";
import { useServices } from "@/hooks/useServices.js";
import { logger } from "@/logger.js";
import type { PaneWorkspaceScope } from "@/v4/paneLayoutStore.js";
import type { SessionLease } from "@/v4/sessionDataLayer.js";

const PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;
type Operation = "refresh" | "more";
type DirectoryPage = Pick<ZCodeSessionSubagentsResult, "revision" | "ended">;

interface DirectoryState {
  page: DirectoryPage | null;
  error: string | null;
  loading: boolean;
}

const EMPTY_ENDED: DirectoryPage["ended"] = { total: 0, items: [] };
const INITIAL_STATE: DirectoryState = { page: null, error: null, loading: true };

interface RequestChain {
  state: DirectoryState;
  inFlight: boolean;
  refreshPending: boolean;
  retry: Operation;
}

export function useSessionSubagents({
  endpoint,
  lease,
  subscriptionId,
  refreshKey,
}: {
  endpoint: PaneWorkspaceScope | undefined;
  lease: SessionLease | null;
  /** 仅当前父会话已有可读投影时传入。 */
  subscriptionId: string | null;
  refreshKey: number | undefined;
}) {
  const { zcodeAgentService } = useServices();
  const workspacePath = endpoint?.workspacePath;
  const workspaceIdentity = endpoint?.workspaceIdentity?.trim() || undefined;
  const remoteSessionId = endpoint?.remoteSessionId;
  const scope = useMemo(() => {
    if (!workspacePath || !lease || !subscriptionId) return null;
    return {
      lease,
      subscriptionId,
      target: {
        workspacePath,
        ...(workspaceIdentity ? { workspaceIdentity } : {}),
        ...(remoteSessionId ? { remoteSessionId } : {}),
        sessionId: lease.sessionId,
      },
      service: zcodeAgentService,
      chain: null as RequestChain | null,
    };
  }, [lease, subscriptionId, workspacePath, workspaceIdentity, remoteSessionId, zcodeAgentService]);
  const [view, setView] = useState<{ chain: RequestChain; state: DirectoryState } | null>(null);

  useLayoutEffect(() => {
    if (!scope) return;
    const chain: RequestChain = {
      state: INITIAL_STATE,
      inFlight: false,
      refreshPending: false,
      retry: "refresh",
    };
    scope.chain = chain;
    return () => {
      scope.chain = null;
    };
  }, [scope]);

  const run = useCallback(
    async (requested: Operation | "retry") => {
      const chain = scope?.chain;
      if (!scope || !chain) return;
      const isCurrent = () => {
        const projection = scope.lease.store.getState();
        return (
          scope.chain === chain &&
          projection.status === "live" &&
          projection.subscriptionId === scope.subscriptionId &&
          projection.snapshot !== null
        );
      };
      if (!isCurrent()) return;
      let operation = requested === "retry" ? chain.retry : requested;
      if (chain.inFlight) {
        if (operation === "refresh") chain.refreshPending = true;
        return;
      }
      const previous = chain.state.page;
      if (operation === "more" && !previous?.ended.nextCursor) return;

      const publish = (state: DirectoryState) => {
        chain.state = state;
        setView({ chain, state });
      };
      const request = (endedLimit: number, endedCursor?: string) =>
        scope.service.listSessionSubagents({
          ...scope.target,
          endedLimit,
          ...(endedCursor ? { endedCursor } : {}),
        });
      const append = (page: DirectoryPage, next: DirectoryPage): DirectoryPage => ({
        revision: page.revision,
        ended: { ...next.ended, items: [...page.ended.items, ...next.ended.items] },
      });

      chain.inFlight = true;
      publish({ ...chain.state, loading: true, error: null });
      // 翻页遇到新版本时保留这次「再显示」的数量，再从首屏重建窗口。
      let requestedCount = Math.max(PAGE_SIZE, previous?.ended.items.length ?? 0);
      if (operation === "more") requestedCount += PAGE_SIZE;
      try {
        while (isCurrent()) {
          chain.refreshPending = false;
          try {
            let result: DirectoryPage;
            if (operation === "more" && previous) {
              const next = await request(PAGE_SIZE, previous.ended.nextCursor);
              if (!isCurrent()) return;
              if (next.revision !== previous.revision) {
                operation = "refresh";
                continue;
              }
              result = append(previous, next);
            } else {
              let page: DirectoryPage | null = await request(
                Math.min(requestedCount, MAX_PAGE_SIZE),
              );
              if (!isCurrent()) return;
              // 新记录插入列表顶部时，扩展窗口，保留用户已加载的旧行和滚动锚点。
              const growth = previous?.ended.items.length
                ? Math.max(0, page.ended.total - previous.ended.total)
                : 0;
              const targetCount = requestedCount + growth;
              while (
                page &&
                !chain.refreshPending &&
                page.ended.items.length < targetCount &&
                page.ended.nextCursor
              ) {
                const next = await request(
                  Math.min(PAGE_SIZE, targetCount - page.ended.items.length),
                  page.ended.nextCursor,
                );
                if (!isCurrent()) return;
                page = next.revision === page.revision ? append(page, next) : null;
              }
              if (!page) continue;
              result = page;
            }
            // 在途失效已知时先不发布旧窗口（尤其是旧空页），合并后按原窗口补查。
            if (chain.refreshPending) {
              operation = "refresh";
              continue;
            }
            publish({
              page: { revision: result.revision, ended: result.ended },
              loading: false,
              error: null,
            });
            return;
          } catch (error) {
            if (!isCurrent()) return;
            if (chain.refreshPending) {
              operation = "refresh";
              continue;
            }
            const message = error instanceof Error ? error.message : String(error);
            chain.retry = requested === "retry" ? chain.retry : requested;
            logger.warn("[subagent-directory] 读取子智能体目录失败", {
              error: message,
              sessionId: scope.target.sessionId,
              workspaceKey: scope.target.workspaceIdentity || scope.target.workspacePath,
            });
            publish({ ...chain.state, error: message, loading: false });
            return;
          }
        }
      } finally {
        // 旧请求只清理自己的一条链，不能解锁新连接的请求。
        chain.inFlight = false;
      }
    },
    [scope],
  );

  useEffect(() => {
    void run("refresh");
  }, [refreshKey, run]);

  const state = view && view.chain === scope?.chain ? view.state : INITIAL_STATE;
  return {
    ended: state.page?.ended ?? EMPTY_ENDED,
    loaded: state.page !== null,
    error: state.error,
    loading: state.loading,
    loadMore: () => run("more"),
    refresh: () => run("refresh"),
    retry: () => run("retry"),
  };
}
