import type {
  IProjectCatalogReadService,
  ProjectCatalogChangeEvent,
  ProjectCatalogSnapshot,
} from "@picode/services";

function applyChange(
  snapshot: ProjectCatalogSnapshot,
  event: ProjectCatalogChangeEvent,
): ProjectCatalogSnapshot | undefined {
  const change = event.change;
  const members = [...snapshot.members];
  switch (change.type) {
    case "member-registered":
      if (
        change.index < 0 ||
        change.index > members.length ||
        members.some((m) => m.id === change.member.id)
      ) {
        return;
      }
      members.splice(change.index, 0, change.member);
      break;
    case "member-alias-changed": {
      const index = members.findIndex((m) => m.id === change.member.id);
      if (index < 0) return;
      members[index] = change.member;
      break;
    }
    case "member-reordered": {
      const member = members[change.fromIndex];
      if (
        !member ||
        member.id !== change.memberId ||
        change.toIndex < 0 ||
        change.toIndex >= members.length
      ) {
        return;
      }
      members.splice(change.fromIndex, 1);
      members.splice(change.toIndex, 0, member);
      break;
    }
    case "member-removed":
      if (members[change.index]?.id !== change.member.id) return;
      members.splice(change.index, 1);
      break;
  }
  return { revision: event.revision, members };
}

export function observeProjectCatalog(
  service: IProjectCatalogReadService,
  onSnapshot: (snapshot: ProjectCatalogSnapshot) => void,
  onError: (error: unknown) => void,
): { dispose(): void; refresh(): void } {
  let snapshot: ProjectCatalogSnapshot | undefined;
  let highestSeenRevision = 0;
  let reading = false;
  let refreshQueued = false;
  let disposed = false;
  let subscribed = false;

  async function readSnapshot(): Promise<void> {
    if (reading || disposed) return;
    reading = true;
    try {
      for (;;) {
        const minimum = Math.max(highestSeenRevision, snapshot?.revision ?? 0);
        const next = await service.getSnapshot();
        if (disposed) return;
        if (next.revision < minimum) {
          throw new Error("Project catalog snapshot predates an already committed revision");
        }
        if (next.revision < highestSeenRevision) continue;
        snapshot = next;
        onSnapshot(next);
        // A synchronous consumer may produce another change while this read is being applied.
        if (disposed || next.revision >= highestSeenRevision) return;
      }
    } catch (error) {
      if (!disposed) {
        snapshot = undefined;
        onError(error);
      }
    } finally {
      reading = false;
      if (refreshQueued && !disposed) {
        refreshQueued = false;
        void readSnapshot();
      }
    }
  }

  // 先在同一条 RPC 端口登记事件，再读基线，否则中间提交可能永远收不到。
  const subscription = service.onChanged((event) => {
    if (disposed || event.revision <= Math.max(highestSeenRevision, snapshot?.revision ?? 0))
      return;
    highestSeenRevision = event.revision;
    if (reading || !subscribed) return;

    const next =
      snapshot && event.revision === snapshot.revision + 1
        ? applyChange(snapshot, event)
        : undefined;
    if (next) {
      snapshot = next;
      onSnapshot(next);
    } else {
      void readSnapshot();
    }
  });
  subscribed = true;
  void readSnapshot();

  return {
    refresh() {
      if (reading) refreshQueued = true;
      else void readSnapshot();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      subscription.dispose();
    },
  };
}
