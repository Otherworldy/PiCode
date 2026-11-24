import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ZCodeAutomationCreateParams } from "@picode/shared";
import { describe, expect, it, vi } from "vitest";
import { AutomationRepo } from "./session/automationRepo.js";
import { AutomationService } from "./session/automationService.js";
import { TodoRepo } from "./todos/todoRepo.js";
import { createWorkspaceTaskChangeDomainHubs } from "./workspaceTaskChangeBridge.js";

const ALPHA = "/projects/alpha";
const BETA = "/projects/beta";

/**
 * Host/scheduler 共用的领域 hub 装配：两个领域各一条源，本地提交产生一条窄帧，
 * 远端帧只回灌到对应 hub 的 onDidChange，不再产生发布帧（无回声）。
 */
describe("workspace task change domain hubs", () => {
  it("publishes a TodoRepo commit through the injected todo source", async () => {
    const dir = await mkdtemp(join(tmpdir(), "workspace-task-change-todos-"));
    const publish = vi.fn();
    const hubs = createWorkspaceTaskChangeDomainHubs({ publish });
    const repo = new TodoRepo(join(dir, "tasks-index.sqlite"), hubs.todoSource);
    try {
      await repo.create({ title: "alpha", prompt: "p", workspacePath: ALPHA });
      expect(publish).toHaveBeenCalledTimes(1);
      expect(publish).toHaveBeenCalledWith({ domain: "todos", workspaceKey: ALPHA });
    } finally {
      repo.close();
      hubs.dispose();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("publishes an AutomationService commit through the injected automation source", async () => {
    const dir = await mkdtemp(join(tmpdir(), "workspace-task-change-automations-"));
    const publish = vi.fn();
    const hubs = createWorkspaceTaskChangeDomainHubs({ publish });
    const repo = new AutomationRepo(join(dir, "tasks-index.sqlite"), 5000, hubs.automationSource);
    const service = new AutomationService(repo);
    const params: ZCodeAutomationCreateParams = {
      title: "alpha",
      cronExpr: "*/5 * * * *",
      prompt: "巡检项目",
      workspacePath: ALPHA,
      recurring: true,
    };
    try {
      await service.create(params);
      expect(publish).toHaveBeenCalledTimes(1);
      expect(publish).toHaveBeenCalledWith({ domain: "automations", workspaceKey: ALPHA });
    } finally {
      repo.close();
      hubs.dispose();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("publishes one domain-tagged frame per local commit and fans out to the hub", () => {
    const publish = vi.fn();
    const hubs = createWorkspaceTaskChangeDomainHubs({ publish });
    const todos: number[] = [];
    const automations: number[] = [];
    hubs.todos.onDidChange(ALPHA, (change) => todos.push(change.revision));
    hubs.automations.onDidChange(ALPHA, (change) => automations.push(change.revision));

    hubs.todoSource.emit(ALPHA);

    expect(todos).toEqual([1]);
    expect(automations).toEqual([]);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledWith({ domain: "todos", workspaceKey: ALPHA });

    hubs.automationSource.emit(BETA);
    expect(publish).toHaveBeenLastCalledWith({ domain: "automations", workspaceKey: BETA });
  });

  it("normalizes the key and ignores blank commits", () => {
    const publish = vi.fn();
    const hubs = createWorkspaceTaskChangeDomainHubs({ publish });
    const changes: number[] = [];
    hubs.todos.onDidChange(ALPHA, (change) => changes.push(change.revision));

    hubs.todoSource.emit("   ");
    hubs.todoSource.emit(`  ${ALPHA}  `);

    expect(changes).toEqual([1]);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledWith({ domain: "todos", workspaceKey: ALPHA });
  });

  it("delivers a remote frame to the matching hub without publishing it again", () => {
    const publish = vi.fn();
    const hubs = createWorkspaceTaskChangeDomainHubs({ publish });
    const todos: number[] = [];
    const automations: number[] = [];
    hubs.todos.onDidChange(ALPHA, (change) => todos.push(change.revision));
    hubs.automations.onDidChange(ALPHA, (change) => automations.push(change.revision));

    expect(hubs.deliver({ domain: "todos", workspaceKey: ALPHA })).toBe(true);

    expect(todos).toEqual([1]);
    expect(automations).toEqual([]);
    expect(publish).not.toHaveBeenCalled();
  });

  it("keeps listener failures and publish failures from breaking the commit", () => {
    const publish = vi.fn(() => {
      throw new Error("publish failed");
    });
    const hubs = createWorkspaceTaskChangeDomainHubs({ publish });
    const changes: number[] = [];
    hubs.todos.onDidChange(ALPHA, () => {
      throw new Error("listener failed");
    });
    hubs.todos.onDidChange(ALPHA, (change) => changes.push(change.revision));

    expect(() => hubs.todoSource.emit(ALPHA)).not.toThrow();
    expect(changes).toEqual([1]);
  });

  it("stops publish and delivery after dispose", async () => {
    const publish = vi.fn();
    const hubs = createWorkspaceTaskChangeDomainHubs({ publish });
    const changes: number[] = [];
    hubs.todos.onDidChange(ALPHA, (change) => changes.push(change.revision));
    const pending = hubs.todos.receive(ALPHA, 1_000);

    hubs.dispose();
    hubs.dispose();
    hubs.todoSource.emit(ALPHA);
    hubs.deliver({ domain: "todos", workspaceKey: ALPHA });

    expect(await pending).toEqual({ kind: "released" });
    expect(changes).toEqual([]);
    expect(publish).not.toHaveBeenCalled();
  });
});
