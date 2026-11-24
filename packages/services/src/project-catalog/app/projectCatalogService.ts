/**
 * 项目目录的唯一写入点（窗口 Host 装配）。
 *
 * 时序：命令进入单写入队列 → 跨进程文件锁内读取最新落盘记录 → 快照落盘 → 广播带递增
 * revision 的领域事件。落盘失败时不替换状态也不广播；读快照先等在途写入完成。
 *
 * 读取与覆盖写在同一把文件锁内完成，另一个窗口 Host 不能在本实例读取与落盘之间插入提交，
 * 因此「各持旧快照整块覆盖」的丢失成员问题不会发生。
 */
import { Emitter } from "@picode/rpc";
import { createUuid } from "@picode/shared";
import { ProjectCatalogError } from "../contract.js";
import type {
  IProjectCatalogService,
  ProjectCatalogChange,
  ProjectCatalogChangeEvent,
  ProjectCatalogMember,
  ProjectCatalogNavigationTarget,
  ProjectCatalogOpenTarget,
  ProjectCatalogSnapshot,
} from "../contract.js";
import {
  applyCatalogAlias,
  insertCatalogMember,
  moveCatalogMember,
  removeCatalogMember,
  resolveCatalogMember,
} from "../domain/catalog.js";
import { mapRestoredWorkspacesToMembers } from "../domain/bootstrap.js";
import type { ProjectCatalogBootstrapSource, ProjectCatalogStore } from "./ports.js";

/** 首次初始化落盘的目录版本；之后的每次提交在此基础上递增。 */
const INITIAL_REVISION = 1;

export interface CreateProjectCatalogServiceOptions {
  readonly store: ProjectCatalogStore;
  readonly bootstrap: ProjectCatalogBootstrapSource;
  readonly createId?: () => string;
}

/** 一个命令要么提交一次变更，要么只返回结果（同身份登记、同值别名、同位置排序）。 */
type CatalogCommit<TResult> = {
  readonly members: readonly ProjectCatalogMember[];
  readonly change: ProjectCatalogChange;
  readonly result: TResult;
};

type CatalogPlan<TResult> = (
  members: readonly ProjectCatalogMember[],
  revision: number,
) => CatalogCommit<TResult> | { readonly result: TResult };

interface CatalogTransactionResult<TResult> {
  readonly value: TResult;
  readonly snapshot: ProjectCatalogSnapshot;
  /** 本次真正提交了变更时才有值；初始化种子不算变更，不广播。 */
  readonly change?: ProjectCatalogChange;
}

function toSnapshot(snapshot: ProjectCatalogSnapshot): ProjectCatalogSnapshot {
  return { revision: snapshot.revision, members: [...snapshot.members] };
}

function toOpenTarget(member: ProjectCatalogMember): ProjectCatalogOpenTarget {
  return {
    memberId: member.id,
    kind: member.kind,
    workspacePath: member.workspacePath,
    ...(member.workspaceIdentity ? { workspaceIdentity: member.workspaceIdentity } : {}),
    workspaceKey: member.workspaceKey,
  };
}

export function createProjectCatalogService(
  options: CreateProjectCatalogServiceOptions,
): IProjectCatalogService {
  const createId = options.createId ?? createUuid;
  const changes = new Emitter<ProjectCatalogChangeEvent>();
  let queue: Promise<void> = Promise.resolve();

  /** 恢复记录只在这里读一次：落盘之后（含空目录）它就是唯一来源。 */
  async function seedSnapshot(): Promise<ProjectCatalogSnapshot> {
    const restored = await options.bootstrap.readRestoredWorkspaces();
    return {
      revision: INITIAL_REVISION,
      members: mapRestoredWorkspacesToMembers(restored, createId),
    };
  }

  /** 单写入队列：命令串行提交，前一个失败不影响后续命令。 */
  function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = queue.then(task, task);
    queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  function commit<TResult>(plan: CatalogPlan<TResult>): Promise<CatalogTransactionResult<TResult>> {
    return enqueue(async () => {
      const outcome = await options.store.transact<CatalogTransactionResult<TResult>>(
        async (persisted) => {
          // 没有落盘记录时在锁内用恢复记录初始化，避免两个窗口各自种一份。
          const current = persisted ?? (await seedSnapshot());
          const planned = plan(current.members, current.revision);
          if (!("change" in planned)) {
            return {
              result: { value: planned.result, snapshot: toSnapshot(current) },
              // 已有记录且无变更时不写；首次初始化种子仍要落盘。
              snapshot: persisted ? null : current,
            };
          }
          const next: ProjectCatalogSnapshot = {
            revision: current.revision + 1,
            members: planned.members,
          };
          return {
            result: { value: planned.result, snapshot: toSnapshot(next), change: planned.change },
            snapshot: next,
          };
        },
      );
      // transact 已 resolve 说明快照落盘成功；订阅者只看到已提交事实。
      if (outcome.change) {
        changes.fire({ revision: outcome.snapshot.revision, change: outcome.change });
      }
      return outcome;
    });
  }

  async function readSnapshot(): Promise<ProjectCatalogSnapshot> {
    return (await commit(() => ({ result: undefined }))).snapshot;
  }

  function resolveTarget(
    snapshot: ProjectCatalogSnapshot,
    memberId: string,
  ): ProjectCatalogOpenTarget {
    return toOpenTarget(resolveCatalogMember(snapshot.members, memberId));
  }

  const service: IProjectCatalogService = {
    getSnapshot: readSnapshot,

    onChanged: changes.event,

    registerMember(input) {
      return commit((members) => {
        const inserted = insertCatalogMember(members, input, createId);
        if (!inserted.created) return { result: { member: inserted.member, created: false } };
        return {
          members: inserted.members,
          change: {
            type: "member-registered",
            member: inserted.member,
            index: inserted.index,
          },
          result: { member: inserted.member, created: true },
        };
      }).then((outcome) => outcome.value);
    },

    setMemberAlias(input) {
      return commit((members) => {
        const result = applyCatalogAlias(members, input.memberId, input.alias);
        if (!result.changed) return { result: result.member };
        return {
          members: result.members,
          change: {
            type: "member-alias-changed",
            member: result.member,
            ...(result.previousAlias ? { previousAlias: result.previousAlias } : {}),
          },
          result: result.member,
        };
      }).then((outcome) => outcome.value);
    },

    reorderMember(input) {
      return commit((members, revision) => {
        // 另一客户端可能已改变目录，不能把旧视图的索引应用到新列表。
        if (input.expectedRevision !== undefined && input.expectedRevision !== revision) {
          throw new ProjectCatalogError("revision-conflict", "项目目录已变更，请刷新后重试");
        }
        const result = moveCatalogMember(members, input.memberId, input.toIndex);
        if (!result.changed) return { result: undefined };
        return {
          members: result.members,
          change: {
            type: "member-reordered",
            memberId: input.memberId,
            fromIndex: result.fromIndex,
            toIndex: result.toIndex,
          },
          result: undefined,
        };
      }).then((outcome) => outcome.snapshot);
    },

    removeMember(input) {
      return commit((members) => {
        const result = removeCatalogMember(members, input.memberId);
        return {
          members: result.members,
          change: { type: "member-removed", member: result.member, index: result.index },
          result: {
            member: result.member,
            index: result.index,
            effect: "directory-only" as const,
          },
        };
      }).then((outcome) => outcome.value);
    },

    async resolveOpenTarget(memberId) {
      return resolveTarget(await readSnapshot(), memberId);
    },

    async resolveNavigationTarget(memberId): Promise<ProjectCatalogNavigationTarget> {
      const target = resolveTarget(await readSnapshot(), memberId);
      return { memberId: target.memberId, kind: target.kind };
    },

    dispose() {
      changes.dispose();
    },
  };

  return service;
}
