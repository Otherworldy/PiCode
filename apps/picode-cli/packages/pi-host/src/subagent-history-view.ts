import type { PiSubagentChild } from "./pi-subagent-index.js";
import { piSubagentRevision, sortPiSubagentChildrenNewestFirst } from "./pi-subagent-index.js";

export type SubagentHistoryView = {
  revision: number;
  ended: readonly PiSubagentChild[];
};

const EMPTY: SubagentHistoryView = { revision: 0, ended: [] };

export function subagentHistoryView(children: readonly PiSubagentChild[]): SubagentHistoryView {
  const ended = sortPiSubagentChildrenNewestFirst(children);
  return { revision: piSubagentRevision(ended) || 1, ended };
}

export function createSubagentHistory(
  scan: () => Promise<readonly PiSubagentChild[]>,
  publish: () => void,
) {
  let current = EMPTY;
  let failure: { cause: unknown } | undefined;
  let invalidated = false;
  let disposed = false;
  let pending: Promise<void> | undefined;
  const waiting = new Set<() => void>();

  function refresh(): Promise<void> {
    if (disposed) return Promise.resolve();
    invalidated = true;
    if (!pending) {
      pending = Promise.resolve()
        .then(async () => {
          // 扫描期间的失效合并为下一次扫描。已提交的目录仍可用于翻页。
          while (invalidated && !disposed) {
            invalidated = false;
            try {
              const next = subagentHistoryView(await scan());
              if (disposed) return;
              current = next;
              failure = undefined;
            } catch (cause) {
              if (disposed) return;
              failure = { cause };
            }
            publish();
          }
        })
        .finally(() => { pending = undefined; });
    }
    return pending;
  }

  return {
    get current() { return current; },
    get failed() { return failure !== undefined; },
    refresh,
    async read() {
      if (!disposed && (current === EMPTY || failure)) {
        const scan = pending ?? refresh();
        const close = Promise.withResolvers<void>();
        waiting.add(close.resolve);
        try {
          await Promise.race([scan, close.promise]);
        } finally {
          waiting.delete(close.resolve);
        }
      }
      if (disposed) throw new Error("subagent_directory_unavailable");
      if (failure) throw failure.cause;
      return current;
    },
    dispose() {
      disposed = true;
      // 关闭时先结算读请求，释放协议槽位；已提交给文件系统的扫描允许自行收尾。
      for (const release of waiting) release();
      waiting.clear();
    },
  };
}
