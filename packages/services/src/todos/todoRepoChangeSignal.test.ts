import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { TodoStateError } from "./todo.js";
import { TodoRepo } from "./todoRepo.js";
import {
  createWorkspaceTaskChangeHub,
  type WorkspaceTaskChange,
  type WorkspaceTaskChangeSource,
} from "../workspaceTaskChange.js";

const ALPHA = "/projects/alpha";
const BETA = "/projects/beta";

async function withRepo(
  run: (repo: TodoRepo) => Promise<void>,
  hub?: WorkspaceTaskChangeSource,
): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "todo-change-signal-"));
  const repo = new TodoRepo(join(dir, "tasks-index.sqlite"), hub);
  try {
    await run(repo);
  } finally {
    repo.close();
    await rm(dir, { recursive: true, force: true });
  }
}

function record(repo: TodoRepo, workspaceKey: string): WorkspaceTaskChange[] {
  const changes: WorkspaceTaskChange[] = [];
  repo.onDidChange(workspaceKey, (change) => changes.push(change));
  return changes;
}

function revisions(changes: WorkspaceTaskChange[]): number[] {
  return changes.map((change) => change.revision);
}

describe("TodoRepo change signal", () => {
  it("emits once after each committed write, scoped to the row workspace", async () => {
    await withRepo(async (repo) => {
      const alpha = record(repo, ALPHA);
      const beta = record(repo, BETA);

      const first = await repo.create({ title: "a", prompt: "p", workspacePath: ALPHA });
      expect(alpha).toEqual([{ revision: 1 }]);
      expect(beta).toEqual([]);
      // 信号只有 revision：没有 id、状态、标题、路径或工作区键。
      expect(Object.keys(alpha[0]!)).toEqual(["revision"]);

      await repo.create({ title: "b", prompt: "p", workspacePath: BETA });
      expect(revisions(alpha)).toEqual([1]);
      expect(revisions(beta)).toEqual([2]);

      await repo.update(first.id, { title: "a2", prompt: "p2" });
      await repo.setTags(first.id, ["bug"]);
      const claimed = await repo.claim(first.id);
      expect(typeof claimed === "object" && claimed !== null).toBe(true);
      if (typeof claimed !== "object" || claimed === null) throw new Error("claim failed");
      await repo.attachRun(claimed.id, {
        baseBranch: "main",
        baseCommit: "abc",
        branchName: "todo/1",
        worktreePath: `${ALPHA}/.worktrees/todo-1`,
        sessionId: "session-1",
      });
      await repo.noteSessionActivity("session-1", false);
      await repo.setError(claimed.id, "merge failed");
      await repo.markDone(claimed.id);
      await repo.delete(claimed.id);

      expect(revisions(alpha)).toEqual([1, 3, 4, 5, 6, 7, 8, 9, 10]);
      expect(revisions(beta)).toEqual([2]);

      // 另一条工作区的写不会让 alpha 收到任何信号。
      await repo.create({ title: "b2", prompt: "p", workspacePath: BETA });
      expect(revisions(alpha)).toHaveLength(9);
      expect(revisions(beta)).toEqual([2, 11]);
    });
  });

  it("covers session settlement, abandon, restore and session removal", async () => {
    await withRepo(async (repo) => {
      const alpha = record(repo, ALPHA);
      const created = await repo.create({ title: "a", prompt: "p", workspacePath: ALPHA });
      await repo.claim(created.id);
      await repo.markFailed(created.id, "boom");
      await repo.abandon(created.id);
      await repo.restore(created.id);
      await repo.claim(created.id);
      await repo.attachRun(created.id, {
        baseBranch: "main",
        baseCommit: "abc",
        branchName: "todo/1",
        worktreePath: `${ALPHA}/.worktrees/todo-1`,
        sessionId: "session-2",
      });
      await repo.noteSessionRemoved("session-2");
      await repo.delete(created.id);

      expect(revisions(alpha)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    });
  });

  it("does not emit for rejected, missing or no-op writes", async () => {
    await withRepo(async (repo) => {
      const alpha = record(repo, ALPHA);
      const created = await repo.create({ title: "a", prompt: "p", workspacePath: ALPHA });

      await expect(repo.markDone(created.id)).rejects.toBeInstanceOf(TodoStateError);
      await expect(repo.restore(created.id)).rejects.toBeInstanceOf(TodoStateError);
      await expect(repo.update("missing", { title: "x", prompt: "y" })).rejects.toBeInstanceOf(
        TodoStateError,
      );
      await expect(repo.abandon("missing")).rejects.toBeInstanceOf(TodoStateError);
      expect(await repo.claim("missing")).toBe("missing");
      expect(await repo.settle("missing", "completed")).toBeNull();
      expect(await repo.noteSessionActivity("missing", false)).toBeNull();
      expect(await repo.markFailed("missing", "boom")).toBeNull();
      await repo.delete("missing");

      expect(revisions(alpha)).toEqual([1]);

      const claimed = await repo.claim(created.id);
      if (typeof claimed !== "object" || claimed === null) throw new Error("claim failed");
      expect(await repo.claim(created.id)).toBe("bad-status");
      await expect(repo.update(created.id, { title: "x", prompt: "y" })).rejects.toBeInstanceOf(
        TodoStateError,
      );
      await expect(repo.markDone(created.id)).rejects.toBeInstanceOf(TodoStateError);

      expect(revisions(alpha)).toEqual([1, 2]);
    });
  });

  it("uses the trimmed workspace identity as the subscription key", async () => {
    await withRepo(async (repo) => {
      const identity = record(repo, "local:alpha");
      const path = record(repo, ALPHA);

      const created = await repo.create({
        title: "a",
        prompt: "p",
        workspacePath: `${ALPHA} `,
        workspaceIdentity: " local:alpha ",
      });

      expect(created.workspaceKey).toBe("local:alpha");
      expect(revisions(identity)).toEqual([1]);
      expect(path).toEqual([]);
    });
  });

  it("stops delivery after unsubscribe and isolates listener failures", async () => {
    await withRepo(async (repo) => {
      const changes: WorkspaceTaskChange[] = [];
      repo.onDidChange(ALPHA, () => {
        throw new Error("listener failed");
      });
      const dispose = repo.onDidChange(ALPHA, (change) => changes.push(change));

      await expect(
        repo.create({ title: "a", prompt: "p", workspacePath: ALPHA }),
      ).resolves.toBeTruthy();
      expect(revisions(changes)).toEqual([1]);

      dispose();
      dispose();
      await repo.create({ title: "b", prompt: "p", workspacePath: ALPHA });
      expect(revisions(changes)).toEqual([1]);
    });
  });

  it("forwards every committed write to the injected hub without echoing other owners", async () => {
    const hub = createWorkspaceTaskChangeHub();
    await withRepo(async (repo) => {
      const forwarded: WorkspaceTaskChange[] = [];
      hub.onDidCommit(ALPHA, (change) => forwarded.push(change));
      const local = record(repo, ALPHA);

      const created = await repo.create({ title: "a", prompt: "p", workspacePath: ALPHA });
      await repo.delete(created.id);

      // 同一次提交同时在实例内源与 hub 上前进一格；两边 revision 各自计数。
      expect(revisions(local)).toEqual([1, 2]);
      expect(revisions(forwarded)).toEqual([1, 2]);

      // 别的所有者写进同一个 hub 的提交不会回声到待办的本地订阅。
      hub.emit(ALPHA);
      expect(revisions(local)).toEqual([1, 2]);
      expect(revisions(forwarded)).toEqual([1, 2, 3]);
    }, hub);
  });
});
