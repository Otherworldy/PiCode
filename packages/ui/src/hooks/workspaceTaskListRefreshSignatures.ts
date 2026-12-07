import type { ZCodeTaskMeta } from "@picode/shared";
import { areStabilizedValuesEquivalent } from "@/v4/taskListItemStabilization.js";
import { getTaskListRowActivity } from "@/v4/taskListRowActivity.js";

type WorkspaceTaskListVersionEntry = readonly [workspaceKey: string, version: number];

interface WorkspaceRemoteSessionSignatureEntry {
  workspaceKey: string;
  remoteSessionId?: string;
  ready: boolean;
}

function sortByWorkspaceKey<T extends { workspaceKey: string }>(entries: ReadonlyArray<T>): T[] {
  return [...entries].sort((left, right) => left.workspaceKey.localeCompare(right.workspaceKey));
}

export function buildWorkspaceTaskListVersionSignature(
  entries: ReadonlyArray<WorkspaceTaskListVersionEntry>,
): string {
  return JSON.stringify([...entries].sort(([left], [right]) => left.localeCompare(right)));
}

export function buildWorkspaceRemoteSessionSignature(
  entries: ReadonlyArray<WorkspaceRemoteSessionSignatureEntry>,
): string {
  return sortByWorkspaceKey(entries)
    .map((entry) => `${entry.workspaceKey}:${entry.remoteSessionId ?? "base"}:${entry.ready}`)
    .join("|");
}

export function areTaskListItemsEquivalent(left: ZCodeTaskMeta[], right: ZCodeTaskMeta[]): boolean {
  if (left.length !== right.length) {
    return false;
  }

  return left.every((leftTask, index) => {
    const rightTask = right[index];
    return Boolean(
      rightTask &&
      leftTask.taskId === rightTask.taskId &&
      leftTask.title === rightTask.title &&
      leftTask.updatedAt === rightTask.updatedAt &&
      leftTask.createdAt === rightTask.createdAt &&
      leftTask.status === rightTask.status &&
      leftTask.unreadAt === rightTask.unreadAt &&
      leftTask.provider === rightTask.provider &&
      leftTask.model === rightTask.model &&
      // 问卷登记和结算可能不改变时间或状态，复用旧行会丢掉这两次更新。
      areStabilizedValuesEquivalent(leftTask.pendingInteraction, rightTask.pendingInteraction) &&
      areStabilizedValuesEquivalent(
        getTaskListRowActivity(leftTask)?.pendingInteractions,
        getTaskListRowActivity(rightTask)?.pendingInteractions,
      ),
    );
  });
}
