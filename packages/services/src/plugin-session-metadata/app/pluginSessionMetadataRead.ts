/**
 * 会话列表的读取面（app 层）：分页切片与 owner 事件订阅。
 *
 * 领域 `listTaskList` 只有 limit、没有 offset，所以分页在桥内做有限扫描：
 * 按 `offset + limit` 取一次再切出当前页（上限见 `PLUGIN_TASK_METADATA_MAX_SCAN`）。
 * 订阅只把 owner 的变更事件当重读信号，不转发事件载荷，也不推增量。
 */
import type {
  PluginTaskMetadataChangePort,
  PluginTaskMetadataErrorCode,
  PluginTaskMetadataListEvent,
  PluginTaskMetadataListInput,
  PluginTaskMetadataPage,
  PluginTaskMetadataSubscription,
  PluginTaskMetadataTarget,
  PluginTaskMetadataTaskPort,
} from "../contract.js";
import {
  PLUGIN_TASK_METADATA_DEFAULT_LIMIT,
  PluginTaskMetadataError,
  pluginTaskMetadataErrorCode,
} from "../contract.js";
import { toPluginTaskMetadataSession } from "../domain/actions.js";
import { metadataWorkspaceScope } from "./sessionMetadataWrites.js";

/** 一次读取的结果：领域失败只回稳定码，授权/owner 失败才抛错。 */
export type MetadataPageOutcome =
  | { page: PluginTaskMetadataPage }
  | { code: PluginTaskMetadataErrorCode };

export async function readSessionList(
  tasks: PluginTaskMetadataTaskPort,
  target: PluginTaskMetadataTarget,
  input: PluginTaskMetadataListInput,
): Promise<MetadataPageOutcome> {
  const kind = input.kind ?? "timeline";
  const offset = input.offset ?? 0;
  const limit = input.limit ?? PLUGIN_TASK_METADATA_DEFAULT_LIMIT;
  try {
    const result = await tasks.listTaskList({
      kind,
      // 一次取到当前页末尾；输入校验已保证 offset + limit 不超过扫描上限。
      limit: offset + limit,
      sortBy: input.sortBy ?? "updated",
      workspaceScopes: [metadataWorkspaceScope(target)],
      ...(input.search ? { search: input.search } : {}),
    });
    const rows = result.items.slice(offset, offset + limit);
    const hasMore = offset + rows.length < result.total;
    return {
      page: {
        hasMore,
        items: rows.map(toPluginTaskMetadataSession),
        kind,
        offset,
        total: result.total,
        ...(hasMore ? { nextOffset: offset + rows.length } : {}),
      },
    };
  } catch (error) {
    return { code: pluginTaskMetadataErrorCode(error) };
  }
}

export interface SessionListSubscriptionInput {
  changes: PluginTaskMetadataChangePort;
  target: PluginTaskMetadataTarget;
  /** 每次读取都经 owner 交付；抛错表示撤权、移除或连接失效。 */
  readPage(): Promise<MetadataPageOutcome>;
  listener(event: PluginTaskMetadataListEvent): void;
}

/**
 * 建立列表订阅：先加监听再读第一页，读取期间合并变更信号，不推送未经复核的增量。
 * 撤权/移除/换代时终止订阅并向消费者发 `closed`；领域失败只发 `failed`，订阅保留。
 */
export async function createSessionListSubscription(
  input: SessionListSubscriptionInput,
): Promise<PluginTaskMetadataSubscription> {
  let closed = false;
  let initializing = true;
  let refreshing = false;
  let dirty = false;
  let unsubscribe: (() => void) | undefined;

  function stop(): void {
    const stopChanges = unsubscribe;
    unsubscribe = undefined;
    closed = true;
    stopChanges?.();
  }

  function emit(event: PluginTaskMetadataListEvent): void {
    if (closed) return;
    try {
      input.listener(event);
    } catch {
      // 消费者异常不得继续读取，也不得抛回 owner 事件源；这里静默停更。
      stop();
    }
  }

  /** 撤权/移除/连接失效：终止订阅并对消费者明确交代原因。 */
  function terminate(reason: unknown): void {
    if (closed) return;
    stop();
    try {
      input.listener({ reason, type: "closed" });
    } catch {
      // 消费者异常不得外泄到 owner 事件源。
    }
  }

  async function refresh(): Promise<void> {
    dirty = false;
    try {
      const outcome = await input.readPage();
      if (closed) return;
      if ("code" in outcome) {
        emit({ code: outcome.code, type: "failed" });
        return;
      }
      emit({ page: outcome.page, type: "page" });
    } catch (error) {
      terminate(error);
    }
  }

  function schedule(): void {
    if (closed) return;
    dirty = true;
    if (initializing || refreshing) return;
    refreshing = true;
    void (async () => {
      while (dirty && !closed) await refresh();
      refreshing = false;
    })();
  }

  unsubscribe = input.changes.subscribe({
    onChange: schedule,
    workspacePath: input.target.workspacePath,
    ...(input.target.workspaceIdentity
      ? { workspaceIdentity: input.target.workspaceIdentity }
      : {}),
  });
  let initial: MetadataPageOutcome;
  try {
    initial = await input.readPage();
    if ("code" in initial) {
      throw new PluginTaskMetadataError(initial.code, "session.list failed");
    }
  } catch (error) {
    stop();
    throw error;
  }
  // 基线读取期间只记住是否变化；提交信号在补读中重新经过授权与领域读取。
  initializing = false;
  if (dirty) schedule();

  return {
    dispose() {
      if (closed) return;
      stop();
    },
    get closed() {
      return closed;
    },
    initialPage: initial.page,
  };
}
