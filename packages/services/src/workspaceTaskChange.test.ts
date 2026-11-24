import { describe, expect, it } from "vitest";
import {
  createWorkspaceTaskChangeHub,
  createWorkspaceTaskChangeSource,
  type WorkspaceTaskChange,
} from "./workspaceTaskChange.js";

/**
 * 待办/自动化提交信号的最小契约：只按工作区键分发 revision，没有行内容，也不跨键泄漏。
 * 这里只验收信号源本身；两个领域所有者各自的提交时机由 todoRepo / automationService 的测试覆盖。
 */
describe("workspace task change source", () => {
  it("delivers a revision-only signal only to the matching workspace key", () => {
    const source = createWorkspaceTaskChangeSource();
    const alpha: WorkspaceTaskChange[] = [];
    const beta: WorkspaceTaskChange[] = [];
    source.onDidChange("/projects/alpha", (change) => alpha.push(change));
    source.onDidChange("/projects/beta", (change) => beta.push(change));

    source.emit("/projects/alpha");

    expect(alpha).toEqual([{ revision: 1 }]);
    expect(beta).toEqual([]);
    // 信号只有 revision：没有行 id、状态、路径、标题或工作区键。
    expect(Object.keys(alpha[0]!)).toEqual(["revision"]);

    source.emit("/projects/beta");
    expect(alpha).toHaveLength(1);
    expect(beta).toEqual([{ revision: 2 }]);
  });

  it("normalizes the workspace key and ignores an empty key", () => {
    const source = createWorkspaceTaskChangeSource();
    const changes: WorkspaceTaskChange[] = [];
    const dispose = source.onDidChange("  /projects/alpha  ", (change) => changes.push(change));

    source.emit("");
    source.emit("   ");
    expect(changes).toEqual([]);

    source.emit("/projects/alpha");
    expect(changes).toEqual([{ revision: 1 }]);
    dispose();
  });

  it("stops delivery after dispose and tolerates repeated dispose", () => {
    const source = createWorkspaceTaskChangeSource();
    const changes: WorkspaceTaskChange[] = [];
    const dispose = source.onDidChange("/projects/alpha", (change) => changes.push(change));

    dispose();
    dispose();
    source.emit("/projects/alpha");

    expect(changes).toEqual([]);
  });

  it("keeps one failing listener from breaking the commit or other listeners", () => {
    const source = createWorkspaceTaskChangeSource();
    const changes: WorkspaceTaskChange[] = [];
    source.onDidChange("/projects/alpha", () => {
      throw new Error("listener failed");
    });
    source.onDidChange("/projects/alpha", (change) => changes.push(change));

    expect(() => source.emit("/projects/alpha")).not.toThrow();
    expect(changes).toEqual([{ revision: 1 }]);
  });

  it("skips a listener disposed earlier in the same dispatch", () => {
    const source = createWorkspaceTaskChangeSource();
    const changes: WorkspaceTaskChange[] = [];
    let disposeSecond = (): void => undefined;
    source.onDidChange("/projects/alpha", () => disposeSecond());
    disposeSecond = source.onDidChange("/projects/alpha", (change) => changes.push(change));

    source.emit("/projects/alpha");

    expect(changes).toEqual([]);
  });
});

/**
 * Hub 契约：与 source 同形的投递，加上不重放已消费提交的停等接收（无声）、单槽 busy 与 dispose。
 * 这里只验收 hub 本身；所有者向 hub 转发（含运行台账与租约心跳排除）由两个领域测试覆盖。
 */
describe("workspace task change hub", () => {
  it("delivers committed revisions to onDidCommit and onDidChange by workspace key", () => {
    const hub = createWorkspaceTaskChangeHub();
    const committed: WorkspaceTaskChange[] = [];
    const changed: WorkspaceTaskChange[] = [];
    const beta: WorkspaceTaskChange[] = [];
    hub.onDidCommit("/projects/alpha", (change) => committed.push(change));
    hub.onDidChange("/projects/alpha", (change) => changed.push(change));
    hub.onDidChange("/projects/beta", (change) => beta.push(change));

    hub.emit("/projects/alpha");

    expect(committed).toEqual([{ revision: 1 }]);
    expect(changed).toEqual([{ revision: 1 }]);
    expect(beta).toEqual([]);
    // 只有 revision：hub 不交付行内容，也不带工作区键。
    expect(Object.keys(committed[0]!)).toEqual(["revision"]);

    hub.emit("/projects/beta");
    expect(committed).toEqual([{ revision: 1 }]);
    expect(beta).toEqual([{ revision: 2 }]);
  });

  it("does not replay a commit to a late subscriber", () => {
    const hub = createWorkspaceTaskChangeHub();
    hub.emit("/projects/alpha");

    const changes: WorkspaceTaskChange[] = [];
    hub.onDidCommit("/projects/alpha", (change) => changes.push(change));

    expect(changes).toEqual([]);
  });

  it("consumes one commit per receive without echoing it again", async () => {
    const hub = createWorkspaceTaskChangeHub();
    hub.emit("/projects/alpha");

    expect(await hub.receive("/projects/alpha", 0)).toEqual({ kind: "changed", revision: 1 });
    // 同一次提交不会被下一次接收重放（无回声）。
    expect(await hub.receive("/projects/alpha", 0)).toEqual({ kind: "idle" });

    hub.emit("/projects/alpha");
    expect(await hub.receive("/projects/alpha", 0)).toEqual({ kind: "changed", revision: 2 });
  });

  it("keeps a single in-flight receive per key and settles it on commit", async () => {
    const hub = createWorkspaceTaskChangeHub();
    const pending = hub.receive("/projects/alpha", 1_000);

    expect(await hub.receive("/projects/alpha", 0)).toEqual({ kind: "busy" });
    // 另一个键有独立槽，不会被占用。
    expect(await hub.receive("/projects/beta", 0)).toEqual({ kind: "idle" });

    hub.emit("/projects/alpha");
    expect(await pending).toEqual({ kind: "changed", revision: 1 });
    expect(await hub.receive("/projects/alpha", 0)).toEqual({ kind: "idle" });
  });

  it("returns idle on timeout and released for a blank key", async () => {
    const hub = createWorkspaceTaskChangeHub();

    expect(await hub.receive("/projects/alpha", 5)).toEqual({ kind: "idle" });
    expect(await hub.receive("   ", 5)).toEqual({ kind: "released" });
  });

  it("stops delivery and ends pending receives on dispose", async () => {
    const hub = createWorkspaceTaskChangeHub();
    const changes: WorkspaceTaskChange[] = [];
    hub.onDidCommit("/projects/alpha", (change) => changes.push(change));
    const pending = hub.receive("/projects/alpha", 1_000);

    hub.dispose();
    hub.dispose();
    hub.emit("/projects/alpha");

    expect(await pending).toEqual({ kind: "released" });
    expect(changes).toEqual([]);
    expect(await hub.receive("/projects/alpha", 0)).toEqual({ kind: "released" });
  });

  it("isolates listener failures and repeated unsubscribe", () => {
    const hub = createWorkspaceTaskChangeHub();
    const changes: WorkspaceTaskChange[] = [];
    const dispose = hub.onDidCommit("/projects/alpha", () => {
      throw new Error("listener failed");
    });
    const keep = hub.onDidCommit("/projects/alpha", (change) => changes.push(change));

    expect(() => hub.emit("/projects/alpha")).not.toThrow();
    expect(changes).toEqual([{ revision: 1 }]);

    dispose();
    dispose();
    keep();
    hub.emit("/projects/alpha");
    expect(changes).toEqual([{ revision: 1 }]);
  });
});
