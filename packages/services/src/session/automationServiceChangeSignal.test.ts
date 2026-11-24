import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ZCodeAutomationCreateParams } from "@picode/shared";
import { describe, expect, it } from "vitest";
import { AutomationRepo, CLAIM_STALE_MS } from "./automationRepo.js";
import { AutomationService } from "./automationService.js";
import {
  createWorkspaceTaskChangeHub,
  type WorkspaceTaskChange,
  type WorkspaceTaskChangeHub,
  type WorkspaceTaskChangeSource,
} from "../workspaceTaskChange.js";

const ALPHA = "/projects/alpha";
const BETA = "/projects/beta";

/** 只断言投递侧：管理服务只转订阅，自己不再提供 emit。 */
interface ChangeFeed {
  onDidChange(workspaceKey: string, listener: (change: WorkspaceTaskChange) => void): () => void;
}

function createParams(workspacePath: string, title: string): ZCodeAutomationCreateParams {
  return {
    title,
    cronExpr: "*/5 * * * *",
    prompt: "巡检项目",
    workspacePath,
    recurring: true,
  };
}

async function withService(
  run: (service: AutomationService, repo: AutomationRepo) => Promise<void>,
  hub?: WorkspaceTaskChangeSource,
): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "automation-change-signal-"));
  const repo = new AutomationRepo(join(dir, "tasks-index.sqlite"), 5000, hub);
  const service = new AutomationService(repo);
  try {
    await run(service, repo);
  } finally {
    repo.close();
    await rm(dir, { recursive: true, force: true });
  }
}

function record(source: ChangeFeed, workspaceKey: string): WorkspaceTaskChange[] {
  const changes: WorkspaceTaskChange[] = [];
  source.onDidChange(workspaceKey, (change) => changes.push(change));
  return changes;
}

function revisions(changes: WorkspaceTaskChange[]): number[] {
  return changes.map((change) => change.revision);
}

/** 一次写只前进一格：既覆盖「提交后发布」，也守住「同一次写不重复发布」。 */
async function committed<T>(changes: WorkspaceTaskChange[], run: () => Promise<T>): Promise<T> {
  const before = changes.length;
  const result = await run();
  expect(changes.length).toBe(before + 1);
  return result;
}

/** 没有实际写入（no-op、幂等重放、租约心跳）：不发布。 */
async function quiet<T>(changes: WorkspaceTaskChange[], run: () => Promise<T>): Promise<T> {
  const before = changes.length;
  const result = await run();
  expect(changes.length).toBe(before);
  return result;
}

describe("AutomationService change signal", () => {
  it("emits once after each management write, scoped to the automation workspace", async () => {
    await withService(async (service) => {
      const alpha = record(service, ALPHA);
      const beta = record(service, BETA);

      const first = await committed(alpha, () => service.create(createParams(ALPHA, "alpha")));
      expect(revisions(alpha)).toEqual([1]);
      expect(beta).toEqual([]);
      // 信号只有 revision：没有 automationId、标题、cron、状态、模型或错误。
      expect(Object.keys(alpha[0]!)).toEqual(["revision"]);

      await committed(beta, () => service.create(createParams(BETA, "beta")));
      expect(revisions(alpha)).toEqual([1]);

      await committed(alpha, () =>
        service.update(first.automationId, { title: "alpha-2" }, { workspacePath: ALPHA }),
      );
      await committed(alpha, () =>
        service.setEnabled(first.automationId, false, { workspacePath: ALPHA }),
      );
      await committed(alpha, () =>
        service.setEnabled(first.automationId, true, { workspacePath: ALPHA }),
      );
      await committed(alpha, () => service.delete(first.automationId, { workspacePath: ALPHA }));

      expect(revisions(alpha)).toEqual([1, 3, 4, 5, 6]);
      expect(revisions(beta)).toEqual([2]);
    });
  });

  it("emits for the scheduler run ledger but never for the lease heartbeat", async () => {
    await withService(async (service, repo) => {
      const alpha = record(service, ALPHA);
      const created = await committed(alpha, () => service.create(createParams(ALPHA, "alpha")));
      const { automationId, workspaceKey } = created;
      const later = Date.now() + 3_600_000;

      const claimed = await committed(alpha, () => repo.claimDue(later));
      expect(claimed.map((automation) => automation.automationId)).toEqual([automationId]);
      await committed(alpha, () => repo.releaseClaim(automationId));

      const runId = `${automationId}:${later}`;
      await committed(alpha, () =>
        repo.upsertRunClaimed({
          runId,
          automationId,
          workspaceKey,
          scheduledAt: later,
          trigger: "schedule",
        }),
      );
      await committed(alpha, () =>
        repo.markRunDispatch({ runId, dispatchStatus: "dispatched", sessionId: "session-1" }),
      );
      await committed(alpha, () => repo.markRunOutcome(runId, "running"));
      await committed(alpha, () =>
        repo.fixRunModelSelection(runId, { providerId: "provider-1", modelId: "model-1" }),
      );
      await committed(alpha, () =>
        repo.markDispatched(automationId, { dispatchedAt: later, nextRunAt: later + 300_000 }),
      );
      await committed(alpha, () =>
        repo.recordSkippedRun({
          runId: `${runId}:skipped`,
          automationId,
          workspaceKey,
          scheduledAt: later,
          trigger: "schedule",
          reason: "missed",
        }),
      );
      await committed(alpha, () =>
        repo.skipAndReschedule({
          automationId,
          runId: `${runId}:rescheduled`,
          workspaceKey,
          scheduledAt: later,
          reason: "missed",
          nextRunAt: later + 300_000,
        }),
      );
      await committed(alpha, () =>
        repo.ensureRunClaimed({
          runId: `${runId}:ensured`,
          automationId,
          workspaceKey,
          scheduledAt: later,
          trigger: "schedule",
        }),
      );

      // manual run：立即运行发布一次；续租心跳不发布；释放与首次派发结算各发布一次。
      const manual = await committed(alpha, () =>
        service.runNow(automationId, { workspacePath: ALPHA }),
      );
      if (!manual) throw new Error("runNow failed");
      await quiet(alpha, () => repo.touchManualClaim(automationId, workspaceKey));
      await committed(alpha, () => repo.releaseManualClaim(automationId, workspaceKey));
      const manualClaims = await committed(alpha, () =>
        repo.claimManualRuns(Date.now() + CLAIM_STALE_MS + 1_000),
      );
      expect(manualClaims.map((claim) => claim.run.runId)).toEqual([manual.run.runId]);
      await committed(alpha, () =>
        repo.markManualRunDispatched({ runId: manual.run.runId, dispatchedAt: Date.now() }),
      );
      // 同一 manual run 的重复结算没有写入，也不是事实变化。
      await quiet(alpha, () =>
        repo.markManualRunDispatched({ runId: manual.run.runId, dispatchedAt: Date.now() }),
      );
      await committed(alpha, () => repo.deleteRun(manual.run.runId));
      await new Promise((resolve) => setTimeout(resolve, 5));
      await committed(alpha, () => repo.pruneRuns(0));
      // 台账写只在 alpha 的工作区发布，没有别的键被顺带唤醒。
      expect(revisions(alpha).length).toBeGreaterThan(1);
    });
  });

  it("publishes the scheduled claim and the end-of-schedule sweep as separate commits", async () => {
    await withService(async (service, repo) => {
      const alpha = record(service, ALPHA);
      const due = await committed(alpha, () => service.create(createParams(ALPHA, "due")));
      const expiring = await committed(alpha, () =>
        service.create(createParams(ALPHA, "expiring")),
      );
      await committed(alpha, () =>
        repo.update(expiring.automationId, { endAt: Date.now() - 1_000 }, { nextRunAt: null }),
      );

      const before = alpha.length;
      const claimed = await repo.claimDue(Date.now() + 3_600_000);

      expect(claimed.map((automation) => automation.automationId)).toEqual([due.automationId]);
      // 到期扫描把 expiring 转终态（一次提交），认领 due（一次提交）。
      expect(alpha.length).toBe(before + 2);
    });
  });

  it("does not emit for unknown ids or out-of-scope writes", async () => {
    await withService(async (service) => {
      const alpha = record(service, ALPHA);
      const created = await committed(alpha, () => service.create(createParams(ALPHA, "alpha")));

      await quiet(alpha, () => service.update("missing", { title: "x" }, { workspacePath: ALPHA }));
      await quiet(alpha, () => service.delete("missing", { workspacePath: ALPHA }));
      await quiet(alpha, () => service.setEnabled("missing", true, { workspacePath: ALPHA }));
      await quiet(alpha, () => service.restart("missing", { workspacePath: ALPHA }));
      await quiet(alpha, () => service.runNow("missing", { workspacePath: ALPHA }));
      await quiet(alpha, () => service.deleteRun("missing:manual:1", { workspacePath: ALPHA }));
      // 别的 workspace 的作用域不能改到 alpha 的自动化。
      await quiet(alpha, () =>
        service.update(created.automationId, { title: "x" }, { workspacePath: BETA }),
      );
      await quiet(alpha, () =>
        service.setEnabled(created.automationId, false, { workspacePath: BETA }),
      );
      await quiet(alpha, () => service.restart(created.automationId, { workspacePath: BETA }));
      await quiet(alpha, () => service.runNow(created.automationId, { workspacePath: BETA }));

      expect(revisions(alpha)).toEqual([1]);
    });
  });

  it("forwards each commit to the injected hub once and never echoes it back locally", async () => {
    const hub: WorkspaceTaskChangeHub = createWorkspaceTaskChangeHub();
    await withService(async (service, repo) => {
      const forwarded = record(hub, ALPHA);
      const local = record(service, ALPHA);

      await service.create(createParams(ALPHA, "alpha"));
      await service.create(createParams(ALPHA, "beta"));
      const claimed = await repo.claimDue(Date.now() + 3_600_000);
      expect(claimed).toHaveLength(2);

      // 一次写一条：管理服务不再自己 emit，否则 hub 会看到双倍提交；
      // 调度认领按认领到的每个自动化各发布一次（两条）。
      expect(revisions(local)).toEqual([1, 2, 3, 4]);
      expect(revisions(forwarded)).toEqual([1, 2, 3, 4]);

      // 别的所有者写进同一个 hub 的提交不会回声到本仓库实例的本地订阅。
      hub.emit(ALPHA);
      expect(revisions(local)).toEqual([1, 2, 3, 4]);
      expect(revisions(forwarded)).toEqual([1, 2, 3, 4, 5]);
    }, hub);
  });

  it("stops delivery after unsubscribe and isolates listener failures", async () => {
    await withService(async (service) => {
      const changes: WorkspaceTaskChange[] = [];
      service.onDidChange(ALPHA, () => {
        throw new Error("listener failed");
      });
      const dispose = service.onDidChange(ALPHA, (change) => changes.push(change));

      await expect(service.create(createParams(ALPHA, "alpha"))).resolves.toBeTruthy();
      expect(revisions(changes)).toEqual([1]);

      dispose();
      dispose();
      await service.create(createParams(ALPHA, "beta"));
      expect(revisions(changes)).toEqual([1]);
    });
  });
});
