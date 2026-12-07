import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ZCodeAutomationCreateParams } from "@picode/shared";
import { describe, expect, it, vi } from "vitest";
import { AutomationRepo } from "./session/automationRepo.js";
import { AutomationService } from "./session/automationService.js";
import { createWorkspaceTaskChangeDomainHubs } from "./workspaceTaskChangeBridge.js";

const ALPHA = "/projects/alpha";
const BETA = "/projects/beta";

/**
 * Host/scheduler 共用的自动化 hub 装配：本地提交产生一条窄帧，
 * 远端帧只回灌到对应 hub 的 onDidChange，不再产生发布帧（无回声）。
 */
describe("workspace task change domain hubs", () => {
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

  it("normalizes the key and ignores blank commits", () => {
    const publish = vi.fn();
    const hubs = createWorkspaceTaskChangeDomainHubs({ publish });
    const changes: number[] = [];
    hubs.automations.onDidChange(ALPHA, (change) => changes.push(change.revision));

    hubs.automationSource.emit("   ");
    hubs.automationSource.emit(`  ${ALPHA}  `);

    expect(changes).toEqual([1]);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledWith({ domain: "automations", workspaceKey: ALPHA });
  });

  it("delivers a remote frame to the matching hub without publishing it again", () => {
    const publish = vi.fn();
    const hubs = createWorkspaceTaskChangeDomainHubs({ publish });
    const automations: number[] = [];
    const otherWorkspace: number[] = [];
    hubs.automations.onDidChange(BETA, (change) => otherWorkspace.push(change.revision));
    hubs.automations.onDidChange(ALPHA, (change) => automations.push(change.revision));

    expect(hubs.deliver({ domain: "automations", workspaceKey: ALPHA })).toBe(true);

    expect(automations).toEqual([1]);
    expect(otherWorkspace).toEqual([]);
    expect(publish).not.toHaveBeenCalled();
  });

  it("keeps listener failures and publish failures from breaking the commit", () => {
    const publish = vi.fn(() => {
      throw new Error("publish failed");
    });
    const hubs = createWorkspaceTaskChangeDomainHubs({ publish });
    const changes: number[] = [];
    hubs.automations.onDidChange(ALPHA, () => {
      throw new Error("listener failed");
    });
    hubs.automations.onDidChange(ALPHA, (change) => changes.push(change.revision));

    expect(() => hubs.automationSource.emit(ALPHA)).not.toThrow();
    expect(changes).toEqual([1]);
  });

  it("stops publish and delivery after dispose", async () => {
    const publish = vi.fn();
    const hubs = createWorkspaceTaskChangeDomainHubs({ publish });
    const changes: number[] = [];
    hubs.automations.onDidChange(ALPHA, (change) => changes.push(change.revision));
    const pending = hubs.automations.receive(ALPHA, 1_000);

    hubs.dispose();
    hubs.dispose();
    hubs.automationSource.emit(ALPHA);
    hubs.deliver({ domain: "automations", workspaceKey: ALPHA });

    expect(await pending).toEqual({ kind: "released" });
    expect(changes).toEqual([]);
    expect(publish).not.toHaveBeenCalled();
  });
});
