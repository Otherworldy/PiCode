import { describe, expect, it } from "vitest";
import type { Event } from "@picode/rpc";
import type { ProjectCatalogChangeEvent } from "../contract.js";
import type { ProjectCatalogBootstrapSource, ProjectCatalogStore } from "../app/ports.js";
import { createProjectCatalogService } from "../app/projectCatalogService.js";
import { createFileWatcherService } from "../../fileWatcher/fileWatcherService.js";
import {
  createWorkspaceChangeObservation,
  type WorkspaceChangeSubscription,
} from "../../fileWatcher/workspaceChangeObservation.js";
import { createProjectCatalogChangeFeed } from "./windowChangeFeed.js";

/**
 * 项目目录的提交源适配（`docs/specs/project-catalog-plugin-changes.md`）：
 * 只有所有者落盘成功后才通知、通知里只有序号、按窗口级提交（不按工作区键过滤）、退订后不留监听。
 */

function createMemoryStore(): ProjectCatalogStore {
  let current: Awaited<ReturnType<ProjectCatalogStore["load"]>> = null;
  return {
    async load() {
      return current;
    },
    async save(snapshot) {
      current = snapshot;
    },
    async transact(operation) {
      const { snapshot, result } = await operation(current);
      if (snapshot) current = snapshot;
      return result;
    },
  };
}

const bootstrap: ProjectCatalogBootstrapSource = {
  async readRestoredWorkspaces() {
    return [];
  },
};

/** 真实所有者 + 只包一层事件入口：适配层看到的仍是所有者的 `onChanged`。 */
function createOwner() {
  let next = 0;
  const service = createProjectCatalogService({
    store: createMemoryStore(),
    bootstrap,
    createId: () => `member-${++next}`,
  });
  let listeners = 0;
  const owner = {
    onChanged: ((listener: (event: ProjectCatalogChangeEvent) => void) => {
      const subscription = service.onChanged(listener);
      listeners += 1;
      return {
        dispose() {
          listeners -= 1;
          subscription.dispose();
        },
      };
    }) as Event<ProjectCatalogChangeEvent>,
  };
  return {
    service,
    owner,
    get listeners() {
      return listeners;
    },
  };
}

describe("project catalog change feed", () => {
  it("notifies once per committed change with the owner revision", async () => {
    const owner = createOwner();
    const revisions: number[] = [];
    const feed = createProjectCatalogChangeFeed(owner.owner);
    const release = feed.onDidChange("/w/alpha", (change) => revisions.push(change.revision));

    // 初始化种子只落盘、不广播：订阅不会为它收到通知。
    expect((await owner.service.getSnapshot()).revision).toBe(1);
    expect(revisions).toEqual([]);

    await owner.service.registerMember({ kind: "local", workspacePath: "/w/alpha" });
    await owner.service.setMemberAlias({ memberId: "member-1", alias: "Alpha" });
    const snapshot = await owner.service.getSnapshot();
    expect(revisions).toEqual([2, snapshot.revision]);
    expect(snapshot.revision).toBe(3);

    // 重复命令不提交：同身份登记不产生新版本，也不会再通知。
    await owner.service.registerMember({ kind: "local", workspacePath: "/w/alpha" });
    expect(revisions).toEqual([2, 3]);
    release();
  });

  it("delivers the same commit to every workspace subscription", async () => {
    const owner = createOwner();
    const alpha: number[] = [];
    const remote: number[] = [];
    const feed = createProjectCatalogChangeFeed(owner.owner);
    const releaseAlpha = feed.onDidChange("/w/alpha", (change) => alpha.push(change.revision));
    const releaseRemote = feed.onDidChange("remote:ssh:host:22:user:/w/alpha", (change) =>
      remote.push(change.revision),
    );

    await owner.service.registerMember({ kind: "local", workspacePath: "/w/alpha" });
    // 目录是窗口级的：一次提交对所有已打开项目行都成立，不按订阅方的工作区键过滤。
    const revision = (await owner.service.getSnapshot()).revision;
    expect(alpha).toEqual([revision]);
    expect(remote).toEqual([revision]);
    releaseAlpha();
    releaseRemote();
  });

  it("releases the owner listener on unsubscribe and on repeated calls", async () => {
    const owner = createOwner();
    const seen: number[] = [];
    const feed = createProjectCatalogChangeFeed(owner.owner);
    const release = feed.onDidChange("/w/alpha", (change) => seen.push(change.revision));
    expect(owner.listeners).toBe(1);

    release();
    release();
    expect(owner.listeners).toBe(0);

    await owner.service.registerMember({ kind: "local", workspacePath: "/w/alpha" });
    expect(seen).toEqual([]);
  });

  it("feeds the change observation for every open project row", async () => {
    const owner = createOwner();
    const watcher = createFileWatcherService();
    const observation = createWorkspaceChangeObservation({
      watcher,
      feeds: () => ({ "projects.changed": createProjectCatalogChangeFeed(owner.owner) }),
    });
    const subscriptions: WorkspaceChangeSubscription[] = [];
    try {
      for (const workspacePath of ["/w/alpha", "remote:ssh:host:22:user:/w/alpha"]) {
        const subscription = await observation.subscribe({
          workspacePath,
          event: "projects.changed",
          instance: {},
        });
        expect(subscription).toBeDefined();
        if (subscription) subscriptions.push(subscription);
      }
      expect(subscriptions).toHaveLength(2);

      await owner.service.registerMember({ kind: "local", workspacePath: "/w/alpha" });
      // 目录是窗口级的：一次提交对同一窗口的每一行都成立，不按订阅方的工作区键过滤。
      for (const subscription of subscriptions) {
        const received = await subscription.receive(50);
        expect(received.kind).toBe("changed");
      }
      // 重复命令不提交：不会有第二次交付。
      await owner.service.registerMember({ kind: "local", workspacePath: "/w/alpha" });
      expect(await subscriptions[0]!.receive(20)).toEqual({ kind: "idle" });
    } finally {
      observation.dispose();
      watcher.disposeAll();
    }
  });
});
