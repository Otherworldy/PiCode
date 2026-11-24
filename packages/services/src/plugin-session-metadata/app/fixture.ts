/**
 * 3.2 适配器测试夹具：领域服务窄面与 owner 端口的可观测替身。
 *
 * 两个替身都只记录调用并返回可控结果，不实现任何领域语义——适配器一旦绕过
 * 单一所有者（例如直接删历史或自己排序），测试就能从调用记录里看出来。
 */
import type { ZCodeTaskMeta } from "@picode/shared";
import type {
  PluginTaskMetadataChangePort,
  PluginTaskMetadataScope,
  PluginTaskMetadataTaskPort,
} from "../contract.js";

export const FIXTURE_WORKSPACE = {
  workspaceIdentity: "remote::/work/project",
  workspacePath: "/work/project",
};

export function fixtureMeta(overrides: Partial<ZCodeTaskMeta> = {}): ZCodeTaskMeta {
  return {
    createdAt: 1,
    mode: "build",
    taskId: "task-1",
    title: "标题",
    titleRevision: 2,
    traceId: "trace-1",
    updatedAt: 2,
    workspacePath: FIXTURE_WORKSPACE.workspacePath,
    workspaceIdentity: FIXTURE_WORKSPACE.workspaceIdentity,
    ...overrides,
  } as ZCodeTaskMeta;
}

type TaskMethod = keyof PluginTaskMetadataTaskPort;
type TaskParams<Name extends TaskMethod> = Parameters<PluginTaskMetadataTaskPort[Name]>[0];
type TaskResult<Name extends TaskMethod> = Awaited<ReturnType<PluginTaskMetadataTaskPort[Name]>>;

/** 领域方法处理器：测试按需替换，默认返回 fixture 结果。 */
export type FakeTaskHandlers = {
  [Name in TaskMethod]: (params: TaskParams<Name>) => Promise<TaskResult<Name>>;
};

export interface PluginTaskMetadataFakes {
  port: PluginTaskMetadataTaskPort & {
    /** 适配器不该调用的历史接口：调用即记为违规。 */
    deleteArchivedTask(params: { taskId: string }): Promise<boolean>;
    deleteTask(params: { taskId: string }): Promise<void>;
  };
  handlers: FakeTaskHandlers;
  /** 每次领域调用按方法名记录入参（含不该调用的历史接口）。 */
  calls: Record<string, unknown[]>;
}

export function createPluginTaskMetadataFakes(): PluginTaskMetadataFakes {
  const calls: Record<string, unknown[]> = {};
  const record = <Name extends TaskMethod>(name: Name, params: TaskParams<Name>) => {
    const list = calls[name] ?? [];
    list.push(params);
    calls[name] = list;
  };
  // 不该被调用的历史接口不属任务面，单独记录。
  const recordForbidden = (name: string, params: unknown) => {
    const list = calls[name] ?? [];
    list.push(params);
    calls[name] = list;
  };
  const handlers: FakeTaskHandlers = {
    archiveTask: async () => fixtureMeta(),
    // 已读 CAS 的权威结论：`cleared` 不由 `unreadAt` 反推。
    clearTaskUnreadIfMatches: async (params) => ({
      cleared: params.expectedUnreadAt === 7,
      meta: fixtureMeta(params.expectedUnreadAt === 7 ? {} : { unreadAt: 11 }),
    }),
    createTask: async () => fixtureMeta({ taskId: "task-new" }),
    deleteArchivedTasks: async (params) => ({
      deletedTaskIds: params.taskIds,
      failedTaskIds: [],
      skippedTaskIds: [],
    }),
    listTaskList: async () => ({ hasMore: false, items: [fixtureMeta()], total: 1 }),
    renameTask: async (params) => fixtureMeta({ title: params.title, titleRevision: 3 }),
    setTaskPinned: async (params) => fixtureMeta({ title: params.pinned ? "已置顶" : "标题" }),
    setTaskUnread: async (params) => fixtureMeta(params.unread ? { unreadAt: 9 } : {}),
    unarchiveTask: async () => fixtureMeta(),
  };

  const port: PluginTaskMetadataFakes["port"] = {
    async archiveTask(params) {
      record("archiveTask", params);
      return handlers.archiveTask(params);
    },
    async createTask(params) {
      record("createTask", params);
      return handlers.createTask(params);
    },
    async clearTaskUnreadIfMatches(params) {
      record("clearTaskUnreadIfMatches", params);
      return handlers.clearTaskUnreadIfMatches(params);
    },
    async deleteArchivedTask(params) {
      recordForbidden("deleteArchivedTask", params);
      return true;
    },
    async deleteArchivedTasks(params) {
      record("deleteArchivedTasks", params);
      return handlers.deleteArchivedTasks(params);
    },
    async deleteTask(params) {
      recordForbidden("deleteTask", params);
    },
    async listTaskList(params) {
      record("listTaskList", params);
      return handlers.listTaskList(params);
    },
    async renameTask(params) {
      record("renameTask", params);
      return handlers.renameTask(params);
    },
    async setTaskPinned(params) {
      record("setTaskPinned", params);
      return handlers.setTaskPinned(params);
    },
    async setTaskUnread(params) {
      record("setTaskUnread", params);
      return handlers.setTaskUnread(params);
    },
    async unarchiveTask(params) {
      record("unarchiveTask", params);
      return handlers.unarchiveTask(params);
    },
  };

  return { calls, handlers, port };
}

export interface FakeOwnerCalls {
  authorize: Array<PluginTaskMetadataScope | undefined>;
  commit: number;
  deliver: number;
  /** commit/deliver 内 prepare 之后的第二次 authorize。 */
  reverified: number;
}

export interface FakeOwner {
  owner: {
    authorize(binding: unknown, scope?: PluginTaskMetadataScope): unknown;
    commit<Prepared, Result>(
      binding: unknown,
      input: {
        scope?: PluginTaskMetadataScope;
        prepare(): Promise<Prepared>;
        write(prepared: Prepared): Promise<Result> | Result;
      },
    ): Promise<Result>;
    deliver<T>(
      binding: unknown,
      input: { scope?: PluginTaskMetadataScope; produce(): Promise<T> },
    ): Promise<T>;
  };
  calls: FakeOwnerCalls;
  /** 让下一次复核抛宿主错误：适配器必须原样上抛，不改成插件可读文案。 */
  failNext(reason: Error): void;
}

export function createFakeOwner(): FakeOwner {
  const calls: FakeOwnerCalls = { authorize: [], commit: 0, deliver: 0, reverified: 0 };
  let nextFailure: Error | undefined;

  const authorize = (_binding: unknown, scope?: PluginTaskMetadataScope) => {
    calls.authorize.push(scope);
    if (nextFailure) {
      const failure = nextFailure;
      nextFailure = undefined;
      throw failure;
    }
    return { granted: true };
  };

  return {
    calls,
    failNext(reason) {
      nextFailure = reason;
    },
    owner: {
      authorize,
      async commit(binding, input) {
        calls.commit += 1;
        authorize(binding, input.scope);
        const prepared = await input.prepare();
        calls.reverified += 1;
        authorize(binding, input.scope);
        return input.write(prepared);
      },
      async deliver(binding, input) {
        calls.deliver += 1;
        authorize(binding, input.scope);
        const produced = await input.produce();
        calls.reverified += 1;
        authorize(binding, input.scope);
        return produced;
      },
    },
  };
}

export interface FakeChanges {
  port: PluginTaskMetadataChangePort;
  /** 每次订阅传入的绑定工作区（事件载荷不转交插件）。 */
  calls: Array<{ workspacePath: string; workspaceIdentity?: string }>;
  /** 触发一次任务列表变化。 */
  emit(): void;
  unsubscribed: number;
}

export function createFakeChanges(): FakeChanges {
  const calls: FakeChanges["calls"] = [];
  const listeners = new Set<() => void>();
  const fake: FakeChanges = {
    calls,
    emit() {
      for (const listener of listeners) listener();
    },
    port: {
      subscribe(input) {
        calls.push({
          workspacePath: input.workspacePath,
          ...(input.workspaceIdentity ? { workspaceIdentity: input.workspaceIdentity } : {}),
        });
        listeners.add(input.onChange);
        return () => {
          fake.unsubscribed += 1;
          listeners.delete(input.onChange);
        };
      },
    },
    unsubscribed: 0,
  };
  return fake;
}
