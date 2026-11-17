import { randomUUID } from "node:crypto";
import type { SessionGoal, SessionId } from "@picode/contracts";
import type { GoalSessionStorePort } from "./goal-capability.js";
import type { PiHostEvent } from "./types.js";

export interface GoalRun {
  id: string;
  targetID: string;
  generation: number;
  tokens: number;
  failed: boolean;
  started: Promise<void>;
  finished: boolean;
}

/** 每次 SDK 执行独立结算；输入重放身份不能兼作可复用的 run 身份。 */
export class GoalRunAccounting {
  current?: GoalRun;
  private heartbeat?: ReturnType<typeof setInterval>;
  private readonly seenMessages = new Set<string>();
  private sourceInputId?: string;
  constructor(
    private readonly deps: {
      sessionID: SessionId;
      store: GoalSessionStorePort;
      mutate<T>(action: () => Promise<T>): Promise<T>;
      target(): SessionGoal | null;
      update(target: SessionGoal | null): void;
      error(error: unknown): void;
    },
  ) {}

  async restoreTarget(): Promise<SessionGoal | null> {
    const { store, sessionID } = this.deps;
    await store.recoverInterruptedTargetRun?.({ sessionID });
    const target = await store.readTarget({ sessionID });
    // 冷打开只恢复事实：崩溃发生在轮次之间时也必须等待显式恢复。
    return target?.status === "active"
      ? store.updateTargetStatus({ sessionID, status: "paused" })
      : target;
  }

  async start(generation: number, isCurrent: () => boolean, sourceInputId?: string): Promise<void> {
    this.sourceInputId = sourceInputId ?? this.sourceInputId;
    const target = this.deps.target();
    if (this.current || target?.status !== "active") return this.current?.started;
    const run: GoalRun = {
      id: `goal_run:${encodeURIComponent(this.sourceInputId ?? target.targetID)}:${randomUUID()}`,
      targetID: target.targetID,
      generation,
      tokens: 0,
      failed: false,
      started: Promise.resolve(),
      finished: false,
    };
    this.current = run;
    run.started = this.deps.mutate(async () => {
      if (!isCurrent()) return;
      const updated = await this.deps.store.startTargetRun?.({
        sessionID: this.deps.sessionID,
        targetID: run.targetID,
        inputID: run.id,
        startedAtMs: Date.now(),
      });
      if (updated) this.deps.update(updated);
    });
    this.heartbeat = setInterval(() => {
      void this.deps
        .mutate(async () => {
          if (this.current !== run || run.finished) return;
          await this.deps.store.heartbeatTargetRun?.({
            sessionID: this.deps.sessionID,
            targetID: run.targetID,
            inputID: run.id,
            seenAtMs: Date.now(),
          });
        })
        .catch(this.deps.error);
    }, 1000);
    this.heartbeat.unref?.();
    await run.started;
  }

  observe(event: PiHostEvent): void {
    const run = this.current;
    if (!run) return;
    if (event.type === "auto_retry_end") {
      run.failed = !event.success;
      return;
    }
    if (event.type !== "message_end" || event.message.role !== "assistant") return;
    const message = event.message;
    const key = message.id ?? `${message.timestamp}:${JSON.stringify(message.usage)}`;
    // 旧轮 usage/abort 晚到时也不能结到新 run；去重范围必须覆盖整个会话。
    if (this.seenMessages.has(key)) return;
    this.seenMessages.add(key);
    {
      const usage = message.usage;
      run.tokens += usage
        ? (usage.totalTokens ??
          (usage.input ?? 0) +
            (usage.output ?? 0) +
            (usage.cacheRead ?? 0) +
            (usage.cacheWrite ?? 0))
        : 0;
    }
    // SDK 会在同一 run 内自动重试；最终有效尝试成功必须清掉暂态 error。
    run.failed = message.stopReason === "error" || message.stopReason === "aborted";
  }

  /** 调用方在同一 mutation 序列里执行，晚到的旧结算只会命中自己的 run。 */
  async finish(status?: "paused"): Promise<void> {
    const run = this.current;
    if (!run || run.finished) return;
    if (this.heartbeat) clearInterval(this.heartbeat);
    const updated = await this.deps.store.finishTargetRun?.({
      sessionID: this.deps.sessionID,
      targetID: run.targetID,
      inputID: run.id,
      endedAtMs: Date.now(),
      tokensUsedDelta: run.tokens,
      ...(status ? { status } : {}),
    });
    // 持久化失败保留同一 run，重试仍使用原 inputID，不能提前丢掉 token 事实。
    run.finished = true;
    this.current = undefined;
    if (updated) this.deps.update(updated);
  }

  dispose(): void {
    if (this.heartbeat) clearInterval(this.heartbeat);
  }
}
