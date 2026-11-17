import { randomUUID } from "node:crypto";
import {
  formatGoalCompletionVerificationPrompt,
  parseGoalCompletionVerificationText,
  failedGoalCompletionVerification,
} from "@picode/contracts";
import type { PiSessionPort } from "./types.js";
import {
  SESSION_ENTRY_TARGET_COMPLETION_VERIFICATION,
  type SessionGoal,
  type SessionId,
  type TargetCompletionVerificationPayload,
  type GoalCompletionVerificationOutput,
} from "@picode/contracts";
import type { GoalState } from "@picode/shared/picode-protocol-v4";
import type { GoalSessionStorePort } from "./goal-capability.js";

/** 复用现有 verification entry；不创建第二份会话历史或存储表。 */
export class GoalVerificationFacts {
  private entries: Array<TargetCompletionVerificationPayload & { at: number }> = [];
  constructor(
    private readonly sessionID: SessionId,
    private readonly store: GoalSessionStorePort,
  ) {}

  async restore(): Promise<void> {
    const entries =
      (await this.store.sessionEntries?.({
        sessionID: this.sessionID,
        type: SESSION_ENTRY_TARGET_COMPLETION_VERIFICATION,
      })) ?? [];
    this.entries = entries.flatMap((entry) => {
      const data = entry.data as { payload?: TargetCompletionVerificationPayload } | undefined;
      return data?.payload ? [{ ...data.payload, at: entry.time.created }] : [];
    });
  }

  next(goal: SessionGoal, anchorAssistantMessageId?: string): TargetCompletionVerificationPayload {
    const iteration =
      this.entries.reduce(
        (n, e) => (e.targetId === goal.targetID ? Math.max(n, e.goalIteration ?? 0) : n),
        0,
      ) + 1;
    return {
      targetId: goal.targetID,
      verificationId: randomUUID(),
      goalIteration: iteration,
      status: "started",
      ...(anchorAssistantMessageId
        ? { anchorAssistantMessageId: anchorAssistantMessageId as never }
        : {}),
    };
  }

  async save(payload: TargetCompletionVerificationPayload): Promise<void> {
    if (!this.store.saveSessionEntry) throw new Error("Goal verification storage unavailable");
    const now = Date.now();
    await this.store.saveSessionEntry({
      id: `goal_verify_${payload.verificationId}_${payload.status}`,
      sessionID: this.sessionID,
      type: SESSION_ENTRY_TARGET_COMPLETION_VERIFICATION,
      time: { created: now, updated: now },
      data: { payload },
    });
    this.entries.push({ ...payload, at: now });
  }

  async verify(pi: PiSessionPort, goal: SessionGoal, signal: AbortSignal) {
    try {
      if (!pi.goalVerify) throw new Error("Pi Goal verifier capability unavailable");
      const text = await pi.goalVerify({
        prompt: formatGoalCompletionVerificationPrompt(goal),
        system:
          "Independently verify the session goal using the actual conversation. Return JSON only. Do not call tools.",
        signal,
      });
      if (!text.trim()) throw new Error("Goal verifier returned empty output");
      return { result: parseGoalCompletionVerificationText(text), failed: false };
    } catch (error) {
      return {
        result: failedGoalCompletionVerification(
          error instanceof Error ? error.message : String(error),
        ),
        failed: true,
      };
    }
  }

  project(goal: SessionGoal, verifying: boolean): GoalState {
    const cancelled = new Set(
      this.entries
        .filter((entry) => entry.status === "cancelled")
        .map((entry) => entry.verificationId),
    );
    const completed = this.entries.filter(
      (e) =>
        e.targetId === goal.targetID &&
        !cancelled.has(e.verificationId) &&
        e.status !== "started" &&
        e.status !== "cancelled",
    );
    const verifications: GoalState["verifications"] = completed.map((entry) => ({
      iteration: entry.goalIteration ?? 1,
      outcome:
        entry.status === "failed_closed"
          ? "failed"
          : entry.verification?.passed
            ? "pass"
            : "notSatisfied",
      at: entry.at,
      anchorRowId: null,
      ...(entry.verification?.reason ? { reason: entry.verification.reason } : {}),
      ...(entry.verification?.nextAction ? { nextAction: entry.verification.nextAction } : {}),
    }));
    return {
      targetId: goal.targetID,
      objective: goal.objective,
      summaryTitle: goal.summaryTitle,
      timeUsedSeconds: goal.timeUsedSeconds,
      activeRunStartedAtMs: goal.activeRunStartedAtMs ?? null,
      status:
        goal.status === "complete"
          ? "verified"
          : goal.status !== "active"
            ? "paused"
            : verifying
              ? "verifying"
              : "active",
      iteration: Math.max(
        1,
        ...this.entries
          .filter((e) => e.targetId === goal.targetID)
          .map((e) => e.goalIteration ?? 1),
      ),
      verifications: verifications.slice(-20),
      iterations: verifications.flatMap((v) =>
        v.nextAction
          ? [
              {
                iteration: v.iteration + 1,
                items: [
                  {
                    id: `goal_${goal.targetID}_${v.iteration + 1}`,
                    content: v.nextAction,
                    status: "pending" as const,
                  },
                ],
                updatedAt: v.at,
              },
            ]
          : [],
      ),
    };
  }
}

export function completedVerification(
  start: TargetCompletionVerificationPayload,
  verification: GoalCompletionVerificationOutput,
  failed = false,
): TargetCompletionVerificationPayload {
  return { ...start, status: failed ? "failed_closed" : "completed", verification };
}
