import type { ProjectCatalogChangeEvent, ProjectCatalogSnapshot } from "@picode/services";
import { describe, expect, it, vi } from "vitest";
import { observeProjectCatalog } from "./projectCatalogProjection.js";

const member = {
  id: "one",
  kind: "local" as const,
  workspacePath: "/work/one",
  workspaceKey: "/work/one",
};

const snapshot = (revision: number, alias?: string): ProjectCatalogSnapshot => ({
  revision,
  members: [{ ...member, ...(alias ? { alias } : {}) }],
});

const event = (revision: number, alias: string): ProjectCatalogChangeEvent => ({
  revision,
  change: { type: "member-alias-changed", member: { ...member, alias } },
});

function fixture() {
  const apply = vi.fn();
  const onError = vi.fn();
  const unsubscribe = vi.fn();
  const getSnapshot = vi.fn<() => Promise<ProjectCatalogSnapshot>>();
  let listen: ((change: ProjectCatalogChangeEvent) => void) | undefined;
  const start = () =>
    observeProjectCatalog(
      {
        getSnapshot,
        onChanged(listener) {
          listen = listener;
          return { dispose: unsubscribe };
        },
      },
      apply,
      onError,
    );
  return {
    getSnapshot,
    start,
    apply,
    onError,
    unsubscribe,
    emit: (e: ProjectCatalogChangeEvent) => listen?.(e),
  };
}

describe("project catalog attachment projection", () => {
  it("honors a refresh requested during a snapshot read", async () => {
    const f = fixture();
    let release!: (value: ProjectCatalogSnapshot) => void;
    f.getSnapshot
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            release = resolve;
          }),
      )
      .mockResolvedValueOnce(snapshot(3, "current"));
    const observer = f.start();
    observer.refresh();
    release(snapshot(1));
    await vi.waitFor(() => expect(f.apply).toHaveBeenLastCalledWith(snapshot(3, "current")));
    observer.dispose();
  });
  it("subscribes before the initial snapshot and discards a baseline older than an in-flight event", async () => {
    const f = fixture();
    f.getSnapshot
      .mockImplementationOnce(async () => {
        f.emit(event(2, "latest"));
        return snapshot(1);
      })
      .mockResolvedValueOnce(snapshot(2, "latest"));
    const observer = f.start();
    await vi.waitFor(() => expect(f.apply).toHaveBeenCalledExactlyOnceWith(snapshot(2, "latest")));
    expect(f.getSnapshot).toHaveBeenCalledTimes(2);
    observer.dispose();
  });

  it("applies continuous changes locally, ignores duplicates, and rereads on a gap", async () => {
    const f = fixture();
    f.getSnapshot.mockResolvedValueOnce(snapshot(1)).mockResolvedValueOnce(snapshot(5, "gap"));
    const observer = f.start();
    await vi.waitFor(() => expect(f.apply).toHaveBeenCalledExactlyOnceWith(snapshot(1)));
    f.emit(event(2, "contiguous"));
    f.emit(event(2, "delayed"));
    expect(f.apply).toHaveBeenCalledTimes(2);
    expect(f.apply).toHaveBeenLastCalledWith(snapshot(2, "contiguous"));
    expect(f.getSnapshot).toHaveBeenCalledTimes(1);
    f.emit(event(4, "missed commit"));
    f.emit(event(5, "gap"));
    await vi.waitFor(() => expect(f.apply).toHaveBeenLastCalledWith(snapshot(5, "gap")));
    expect(f.getSnapshot).toHaveBeenCalledTimes(2);
    observer.dispose();
  });

  it("drops the baseline on read failure and uses the next event to resync", async () => {
    const f = fixture();
    f.getSnapshot
      .mockResolvedValueOnce(snapshot(1))
      .mockRejectedValueOnce(new Error("read failed"))
      .mockResolvedValueOnce(snapshot(4, "recovered"));
    const observer = f.start();
    await vi.waitFor(() => expect(f.apply).toHaveBeenCalledExactlyOnceWith(snapshot(1)));
    // A malformed consecutive delta must be followed by a new baseline, not replayed onto revision 1.
    f.emit({ revision: 2, change: { type: "member-removed", index: 1, member } });
    await vi.waitFor(() => expect(f.onError).toHaveBeenCalledTimes(1));
    f.emit(event(4, "recovered"));
    await vi.waitFor(() => expect(f.apply).toHaveBeenLastCalledWith(snapshot(4, "recovered")));
    expect(f.getSnapshot).toHaveBeenCalledTimes(3);
    observer.dispose();
  });

  it("does not publish a late snapshot or start new work after the old attachment is disposed", async () => {
    const f = fixture();
    const pending = Promise.withResolvers<ProjectCatalogSnapshot>();
    f.getSnapshot.mockReturnValue(pending.promise);
    const observer = f.start();
    observer.dispose();
    observer.dispose();
    f.emit(event(3, "old port"));
    pending.resolve(snapshot(1));
    await pending.promise;
    expect(f.unsubscribe).toHaveBeenCalledTimes(1);
    expect(f.getSnapshot).toHaveBeenCalledTimes(1);
    expect(f.apply).not.toHaveBeenCalled();
  });
});
