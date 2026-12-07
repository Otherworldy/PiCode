import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createFileWatcherService } from "./fileWatcherService.js";
import {
  createWorkspaceChangeObservation,
  type WorkspaceChangeFeed,
  type WorkspaceChangeObservation,
  type WorkspaceChangeReceive,
  type WorkspaceChangeSubscription,
} from "./workspaceChangeObservation.js";

/**
 * 有界变更监听投影的验收（OpenSpec 4.3 的「监听」）。
 *
 * 用真实临时工作区与真实 `IFileWatcherService`：交付物只有一次合并后的失效与序号，没有路径；
 * 停等接收按窗口结算；释放立刻结束在途接收，且不会留下仍在监听的 watcher。
 */

const workspaces: string[] = [];
const opened: Array<{
  observation: WorkspaceChangeObservation;
  watcher: ReturnType<typeof createFileWatcherService>;
}> = [];

afterEach(async () => {
  for (const entry of opened.splice(0)) {
    entry.observation.dispose();
    entry.watcher.disposeAll();
  }
  await Promise.all(
    workspaces.splice(0).map((workspace) => rm(workspace, { force: true, recursive: true })),
  );
});

function open(): ReturnType<typeof createWorkspaceChangeObservation> & {
  watcher: ReturnType<typeof createFileWatcherService>;
} {
  const watcher = createFileWatcherService();
  const observation = createWorkspaceChangeObservation({ watcher });
  opened.push({ observation, watcher });
  return Object.assign(observation, { watcher });
}

async function makeWorkspace(prefix = "plugin-workspace-changes-"): Promise<string> {
  const workspace = await mkdtemp(join(tmpdir(), prefix));
  workspaces.push(workspace);
  return workspace;
}

/** 轮询真实 fs 事件：watcher 自身有 150ms 防抖，不能用固定 sleep 断言。 */
async function receiveChanged(
  subscription: WorkspaceChangeSubscription,
  timeoutMs = 5_000,
): Promise<WorkspaceChangeReceive> {
  const startedAt = Date.now();
  for (;;) {
    const received = await subscription.receive(Math.max(1, timeoutMs - (Date.now() - startedAt)));
    if (received.kind !== "idle") return received;
    if (Date.now() - startedAt >= timeoutMs) return received;
  }
}

async function write(filePath: string, content: string): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, content);
}

describe("createWorkspaceChangeObservation", () => {
  it("delivers one bounded invalidation without the changed path", async () => {
    const workspacePath = await makeWorkspace();
    const observation = open();
    const instance = {};
    const subscription = await observation.subscribe({ workspacePath, instance });
    expect(subscription).toBeDefined();
    if (!subscription) throw new Error("expected a subscription");
    expect(subscription.workspaceKey).toBe(workspacePath);
    expect(subscription.subscriptionId).toMatch(/^wc-\d+$/u);

    const pending = receiveChanged(subscription, 10_000);
    await write(join(workspacePath, "notes.md"), "one");

    const received = await pending;
    expect(received.kind).toBe("changed");
    if (received.kind !== "changed") throw new Error("expected a change");
    expect(received.revision).toBeGreaterThanOrEqual(1);
    // 失效事件只有序号：没有路径、文件名或内容可以泄露。
    expect(Object.keys(received)).toEqual(["kind", "revision"]);
    expect(JSON.stringify(received)).not.toContain("notes.md");
    expect(JSON.stringify(received)).not.toContain(workspacePath);
    expect(observation.current(instance)).toBe(subscription);
  });

  it("coalesces a burst into a single latched invalidation", async () => {
    const workspacePath = await makeWorkspace();
    const observation = open();
    const instance = {};
    const subscription = await observation.subscribe({ workspacePath, instance });
    if (!subscription) throw new Error("expected a subscription");

    // 先交付一次：watcher 的 150ms 防抖把这一批改动合成一个事件。
    const opened = receiveChanged(subscription, 10_000);
    await write(join(workspacePath, "a.ts"), "a");
    const first = await opened;
    if (first.kind !== "changed") throw new Error("expected a change");

    // 没有接收方时的第二轮改动：闩锁只留最新一格，不为每个文件留一格。
    for (const name of ["b.ts", "c.ts", "d.ts"]) {
      await write(join(workspacePath, name), name);
    }
    await new Promise((resolve) => setTimeout(resolve, 800));
    const latched = await subscription.receive(2_000);
    expect(latched.kind).toBe("changed");
    if (latched.kind !== "changed") throw new Error("expected a change");
    // 序号前进不等于交付次数：中间那些改动已合并进这一次交付。
    expect(latched.revision).toBeGreaterThan(first.revision);

    // 闩锁已经取走：这一批只交付一次，没有补发。
    expect(await subscription.receive(200)).toEqual({ kind: "idle" });
  });

  it("answers idle after the hold window and busy for a second receiver", async () => {
    const workspacePath = await makeWorkspace();
    const observation = open();
    const instance = {};
    const subscription = await observation.subscribe({ workspacePath, instance });
    if (!subscription) throw new Error("expected a subscription");

    expect(await subscription.receive(10)).toEqual({ kind: "idle" });

    const parked = subscription.receive(2_000);
    // 同一订阅同时只允许一次接收：第二次不排队、不改动在途那一次。
    expect(await subscription.receive(10)).toEqual({ kind: "busy" });
    expect(await parked).toEqual({ kind: "idle" });
  });

  it("reuses one subscription per instance and re-opens after a workspace switch", async () => {
    const workspacePath = await makeWorkspace();
    const otherPath = await makeWorkspace("plugin-workspace-changes-other-");
    const observation = open();
    const instance = {};

    const [first, concurrent] = await Promise.all([
      observation.subscribe({ workspacePath, instance }),
      observation.subscribe({ workspacePath, instance }),
    ]);
    expect(first).toBeDefined();
    // 并发订阅只打开一个 watcher，两个调用拿同一份订阅。
    expect(concurrent).toBe(first);
    expect(await observation.subscribe({ workspacePath, instance })).toBe(first);

    const switched = await observation.subscribe({ workspacePath: otherPath, instance });
    expect(switched).not.toBe(first);
    expect(switched?.workspaceKey).toBe(otherPath);
    expect(observation.current(instance)).toBe(switched);
    // 旧订阅已经结束：再接收只会得到 released，不会拿到新工作区的事件。
    expect(await first?.receive(10)).toEqual({ kind: "released" });
  });

  it("ends the parked receive on release and stops watching", async () => {
    const workspacePath = await makeWorkspace();
    const observation = open();
    const instance = {};
    const subscription = await observation.subscribe({ workspacePath, instance });
    if (!subscription) throw new Error("expected a subscription");

    const parked = subscription.receive(30_000);
    subscription.release();
    // 释放不等窗口到期：在途接收立刻结算。
    expect(await parked).toEqual({ kind: "released" });
    expect(observation.current(instance)).toBeUndefined();

    // 幂等：重复释放与释放后再接收都不重建订阅。
    subscription.release();
    observation.release(instance);
    expect(await subscription.receive(10)).toEqual({ kind: "released" });

    await write(join(workspacePath, "after-release.ts"), "x");
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(await subscription.receive(10)).toEqual({ kind: "released" });
  });

  it("releases per instance so another client never sees this subscription", async () => {
    const workspacePath = await makeWorkspace();
    const observation = open();
    const first = {};
    const second = {};
    const firstSubscription = await observation.subscribe({ workspacePath, instance: first });
    const secondSubscription = await observation.subscribe({ workspacePath, instance: second });
    expect(firstSubscription).not.toBe(secondSubscription);
    expect(firstSubscription?.subscriptionId).not.toBe(secondSubscription?.subscriptionId);
    if (!firstSubscription || !secondSubscription) throw new Error("expected subscriptions");

    // 第二份订阅的停等接收在进行中，释放第一份不能影响它。
    const pending = receiveChanged(secondSubscription, 10_000);
    observation.release(first);
    expect(observation.current(first)).toBeUndefined();
    expect(observation.current(second)).toBe(secondSubscription);

    await write(join(workspacePath, "shared.ts"), "x");
    expect((await pending).kind).toBe("changed");

    // 第一份结束（另一份的事件不会凑过编号投递给它）
    expect(await firstSubscription.receive(10)).toEqual({ kind: "released" });
    secondSubscription.release();
  });

  it("does not subscribe when the workspace path cannot be watched", async () => {
    const workspacePath = await makeWorkspace();
    const observation = open();
    const instance = {};
    expect(
      await observation.subscribe({ workspacePath: join(workspacePath, "missing"), instance }),
    ).toBeUndefined();
    expect(observation.current(instance)).toBeUndefined();
  });

  it("releases every subscription on dispose", async () => {
    const workspacePath = await makeWorkspace();
    const watcher = createFileWatcherService();
    const observation = createWorkspaceChangeObservation({ watcher });
    const instance = {};
    const subscription = await observation.subscribe({ workspacePath, instance });
    if (!subscription) throw new Error("expected a subscription");
    const parked = subscription.receive(30_000);
    observation.dispose();
    watcher.disposeAll();

    expect(await parked).toEqual({ kind: "released" });
    expect(await observation.subscribe({ workspacePath, instance })).toBeUndefined();
  });
});

/**
 * 领域提交信号（OpenSpec 4.4）：同一份观察也能按事件 ID 接领域所有者的窄提交源。
 *
 * 只验收投影层：信号源由 fake feed 代表，事件之间互不串线，没有 feed 的事件一律不建立订阅。
 */
function createFakeFeed() {
  const listeners = new Map<string, Set<() => void>>();
  const feed: WorkspaceChangeFeed & {
    emit(workspaceKey: string): void;
    count(workspaceKey: string): number;
  } = {
    onDidChange(workspaceKey, listener) {
      const keyed = listeners.get(workspaceKey) ?? new Set();
      const wrapped = (): void => listener({ revision: 1 });
      keyed.add(wrapped);
      listeners.set(workspaceKey, keyed);
      return () => {
        keyed.delete(wrapped);
        if (keyed.size === 0) listeners.delete(workspaceKey);
      };
    },
    emit(workspaceKey) {
      for (const listener of [...(listeners.get(workspaceKey) ?? [])]) listener();
    },
    count(workspaceKey) {
      return listeners.get(workspaceKey)?.size ?? 0;
    },
  };
  return feed;
}

describe("createWorkspaceChangeObservation domain feeds", () => {
  it("delivers a domain commit as a revision-only invalidation", async () => {
    const workspacePath = await makeWorkspace();
    const automations = createFakeFeed();
    const watcher = createFileWatcherService();
    const observation = createWorkspaceChangeObservation({
      watcher,
      feeds: () => ({ "workspace.automations.changed": automations }),
    });
    opened.push({ observation, watcher });
    const instance = {};

    const subscription = await observation.subscribe({
      workspacePath,
      instance,
      event: "workspace.automations.changed",
    });
    expect(subscription).toBeDefined();
    if (!subscription) throw new Error("expected a subscription");
    expect(subscription.workspaceKey).toBe(workspacePath);
    expect(automations.count(workspacePath)).toBe(1);

    automations.emit(workspacePath);
    const received = await subscription.receive(50);
    expect(received.kind).toBe("changed");
    if (received.kind !== "changed") throw new Error("expected a change");
    // 领域信号同样只有一格序号：没有 id、状态、路径或工作区键。
    expect(Object.keys(received)).toEqual(["kind", "revision"]);
    expect(received.revision).toBe(1);

    // 别的键的提交不投递：订阅按工作区键绑定。
    automations.emit("/projects/other");
    expect(await subscription.receive(20)).toEqual({ kind: "idle" });
  });

  it("keeps file watcher, automation and project catalog events independent", async () => {
    const workspacePath = await makeWorkspace();
    const automations = createFakeFeed();
    const projects = createFakeFeed();
    const watcher = createFileWatcherService();
    const observation = createWorkspaceChangeObservation({
      watcher,
      feeds: () => ({
        "workspace.automations.changed": automations,
        "projects.changed": projects,
      }),
    });
    opened.push({ observation, watcher });
    const instance = {};

    const files = await observation.subscribe({ workspacePath, instance });
    const automationChanges = await observation.subscribe({
      workspacePath,
      instance,
      event: "workspace.automations.changed",
    });
    const projectChanges = await observation.subscribe({
      workspacePath,
      instance,
      event: "projects.changed",
    });
    if (!files || !automationChanges || !projectChanges) throw new Error("expected subscriptions");
    expect(observation.current(instance)).toBe(files);
    expect(observation.current(instance, "workspace.automations.changed")).toBe(automationChanges);
    expect(observation.current(instance, "projects.changed")).toBe(projectChanges);

    const pendingFiles = receiveChanged(files, 10_000);
    await write(join(workspacePath, "notes.md"), "one");
    expect((await pendingFiles).kind).toBe("changed");
    expect(await automationChanges.receive(0)).toEqual({ kind: "idle" });
    expect(await projectChanges.receive(0)).toEqual({ kind: "idle" });

    automations.emit(workspacePath);
    expect(await files.receive(0)).toEqual({ kind: "idle" });
    expect(await automationChanges.receive(0)).toEqual({ kind: "changed", revision: 1 });
    expect(await projectChanges.receive(0)).toEqual({ kind: "idle" });

    projects.emit(workspacePath);
    expect(await files.receive(0)).toEqual({ kind: "idle" });
    expect(await automationChanges.receive(0)).toEqual({ kind: "idle" });
    expect(await projectChanges.receive(0)).toEqual({ kind: "changed", revision: 1 });
  });

  it("fails closed for an event without a feed", async () => {
    const workspacePath = await makeWorkspace();
    const automations = createFakeFeed();
    const watcher = createFileWatcherService();
    const observation = createWorkspaceChangeObservation({
      watcher,
      feeds: () => ({ "workspace.automations.changed": automations }),
    });
    opened.push({ observation, watcher });
    const instance = {};

    expect(observation.supports("workspace.changed")).toBe(true);
    expect(observation.supports("workspace.automations.changed")).toBe(true);
    // 没有注入项目目录的提交源：不建立订阅，也不伪造空订阅。
    expect(observation.supports("projects.changed")).toBe(false);
    expect(
      await observation.subscribe({
        workspacePath,
        instance,
        event: "projects.changed",
      }),
    ).toBeUndefined();
    expect(observation.current(instance, "projects.changed")).toBeUndefined();
    expect(automations.count(workspacePath)).toBe(0);

    const observationWithoutFeeds = createWorkspaceChangeObservation({ watcher });
    opened.push({ observation: observationWithoutFeeds, watcher });
    expect(observationWithoutFeeds.supports("workspace.automations.changed")).toBe(false);
  });

  it("unsubscribes the feed listener on release and workspace switch", async () => {
    const workspacePath = await makeWorkspace();
    const otherPath = await makeWorkspace("plugin-workspace-changes-other-");
    const automations = createFakeFeed();
    const watcher = createFileWatcherService();
    const observation = createWorkspaceChangeObservation({
      watcher,
      feeds: () => ({ "workspace.automations.changed": automations }),
    });
    opened.push({ observation, watcher });
    const instance = {};

    const first = await observation.subscribe({
      workspacePath,
      instance,
      event: "workspace.automations.changed",
    });
    if (!first) throw new Error("expected a subscription");
    // 同一实例换工作区：旧订阅结束，旧键上的 feed 监听必须回收。
    const switched = await observation.subscribe({
      workspacePath: otherPath,
      instance,
      event: "workspace.automations.changed",
    });
    expect(switched).not.toBe(first);
    expect(automations.count(workspacePath)).toBe(0);
    expect(automations.count(otherPath)).toBe(1);
    expect(await first.receive(10)).toEqual({ kind: "released" });

    observation.release(instance);
    expect(automations.count(otherPath)).toBe(0);
    expect(await switched?.receive(10)).toEqual({ kind: "released" });
  });
});
