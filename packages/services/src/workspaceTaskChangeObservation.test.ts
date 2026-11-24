import { describe, expect, it, vi } from "vitest";
import { createWorkspaceChangeObservation } from "./fileWatcher/workspaceChangeObservation.js";
import { createWorkspaceTaskChangeDomainHubs } from "./workspaceTaskChangeBridge.js";

const ALPHA = "/projects/alpha";
const BETA = "/projects/beta";

function createUnusedWatcher() {
  return {
    watch: vi.fn(async () => {
      throw new Error("domain events must not open a file watcher");
    }),
    unwatch: vi.fn(async () => undefined),
    onDynamicChange: vi.fn(),
  };
}

/**
 * 观察层的事件键分区：待办与自动化各用一个 hub，远端失效回灌后与本地提交走同一个扇出，
 * 且文件 watcher 不会被领域事件打开。
 */
describe("workspace task change observation wiring", () => {
  it("keeps todos/automations on separate event keys and accepts remote invalidation", async () => {
    const hubs = createWorkspaceTaskChangeDomainHubs();
    const observation = createWorkspaceChangeObservation({
      watcher: createUnusedWatcher(),
      feeds: () => ({
        "workspace.todos.changed": hubs.todos,
        "workspace.automations.changed": hubs.automations,
      }),
    });
    const todoInstance = {};
    const automationInstance = {};
    const todoSubscription = await observation.subscribe({
      workspacePath: ALPHA,
      instance: todoInstance,
      event: "workspace.todos.changed",
    });
    const automationSubscription = await observation.subscribe({
      workspacePath: ALPHA,
      instance: automationInstance,
      event: "workspace.automations.changed",
    });
    expect(todoSubscription).toBeDefined();
    expect(automationSubscription).toBeDefined();
    expect(observation.supports("workspace.todos.changed")).toBe(true);
    expect(observation.supports("workspace.automations.changed")).toBe(true);

    hubs.todoSource.emit(ALPHA);
    expect(await todoSubscription!.receive(0)).toEqual({ kind: "changed", revision: 1 });
    expect(await automationSubscription!.receive(0)).toEqual({ kind: "idle" });

    // 另一个工作区的提交不会投递到本订阅。
    hubs.todoSource.emit(BETA);
    expect(await todoSubscription!.receive(0)).toEqual({ kind: "idle" });

    // 远端失效只回灌对应事件，并且与本地提交一样触发观察。
    hubs.deliver({ domain: "automations", workspaceKey: ALPHA });
    expect(await automationSubscription!.receive(0)).toEqual({ kind: "changed", revision: 1 });
    expect(await todoSubscription!.receive(0)).toEqual({ kind: "idle" });

    hubs.deliver({ domain: "todos", workspaceKey: ALPHA });
    expect(await todoSubscription!.receive(0)).toEqual({ kind: "changed", revision: 2 });

    todoSubscription!.release();
    expect(await todoSubscription!.receive(0)).toEqual({ kind: "released" });
    expect(await automationSubscription!.receive(10)).toEqual({ kind: "idle" });

    observation.dispose();
    hubs.dispose();
  });
});
