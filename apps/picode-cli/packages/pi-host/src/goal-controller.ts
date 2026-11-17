import { assertGoalClearScope, clearHostedGoal } from "./goal-clearing.js";
import { GoalRunAccounting } from "./goal-run-accounting.js";
import { admitGoalInput, startGoalExecution, continueGoalExecution } from "./goal-admission.js";
import {
  type SessionGoal,
  type SessionId,
  type TargetCompletionVerificationPayload,
} from "@picode/contracts";
import type { ConversationInputIntent, GoalState } from "@picode/shared/picode-protocol-v4";
import { piSessionBusy, type CommandBridge } from "./command-bridge.js";
import type {
  HostedGoalCapability,
  GoalSessionStorePort,
  GoalSubmitInput,
} from "./goal-capability.js";
import type { HostQueue } from "./host-queue.js";
import { GoalInputLedger } from "./goal-input-ledger.js";
import { GoalVerificationFacts, completedVerification } from "./goal-verification-facts.js";
import type { PiHostEvent, PiInputIdentity, PiSessionPort } from "./types.js";

/** Hosted Goal 的唯一执行者；普通输入、GUIDE 和续轮共享 HostQueue 消费边界。 */
export class HostedGoalController implements HostedGoalCapability {
  private store?: GoalSessionStorePort;
  private ensureSession?: () => Promise<void>;
  private ledger?: GoalInputLedger;
  private facts?: GoalVerificationFacts;
  private target: SessionGoal | null = null;
  private generation = 0;
  private clearedGeneration = -1;
  private operation?: object;
  private stopping = 0;
  private disposed = false;
  private verifier?: AbortController;
  private verificationStart?: TargetCompletionVerificationPayload;
  private runs?: GoalRunAccounting;
  private settling?: Promise<void>;
  private mutations: Promise<unknown> = Promise.resolve();
  private needsVerification = false;
  private needsContinuation = false;
  private nextAction?: { reason: string; nextAction?: string };
  private admissionSeq = 0;

  constructor(
    private readonly deps: {
      sessionId: string;
      pi: PiSessionPort;
      queue: HostQueue;
      bridge: CommandBridge;
      publish: (goal: GoalState | null, verifying: boolean) => void;
      hasBackgroundWork: () => boolean;
      error: (error: unknown) => void;
      modeBlocked: () => boolean;
      beforeAbort?: () => void;
    },
  ) {}
  get blocksModes(): boolean {
    return (
      this.busy ||
      (this.target !== null && this.target.status !== "complete") ||
      this.deps.queue.snapshot().items.some((item) => item.kind === "sendGoalCommand")
    );
  }
  get busy(): boolean {
    return this.stopping > 0 || this.operation !== undefined || this.settling !== undefined;
  }
  configure(input: { store: GoalSessionStorePort; ensureSession: () => Promise<void> }): void {
    this.store = input.store;
    this.ensureSession = input.ensureSession;
    this.ledger = new GoalInputLedger(this.deps.sessionId as SessionId, input.store);
    this.facts = new GoalVerificationFacts(this.deps.sessionId as SessionId, input.store);
    this.runs = new GoalRunAccounting({
      sessionID: this.sessionID,
      store: input.store,
      mutate: (action) => this.mutate(action),
      target: () => this.target,
      update: (target) => {
        this.target = target;
        this.publish();
      },
      error: this.deps.error,
    });
  }
  private get sessionID(): SessionId {
    return this.deps.sessionId as SessionId;
  }
  private mutate<T>(action: () => Promise<T>): Promise<T> {
    const result = this.mutations.then(action);
    this.mutations = result.catch(() => undefined);
    return result;
  }
  private current(generation: number): boolean {
    return !this.disposed && this.generation === generation && this.stopping === 0;
  }
  private async refreshTarget(generation: number, targetID: string): Promise<boolean> {
    const latest = await this.store!.readTarget({ sessionID: this.sessionID });
    if (!this.current(generation)) return false;
    if (latest?.targetID === targetID && latest.status === "active") return true;
    // 持久化目标已替换/暂停时，内存 generation 相同也不能采信旧验证。
    this.invalidate();
    this.target = latest;
    this.publish();
    return false;
  }
  private publish(): void {
    this.deps.publish(
      this.target && this.facts ? this.facts.project(this.target, Boolean(this.verifier)) : null,
      Boolean(this.verifier),
    );
  }
  async read(): Promise<SessionGoal | null> {
    await this.mutations;
    return this.store?.readTarget({ sessionID: this.sessionID }) ?? null;
  }
  async restore(): Promise<void> {
    if (!this.store) return;
    await this.mutate(async () => {
      this.target = await this.runs!.restoreTarget();
      await this.facts!.restore();
      this.publish();
    });
  }

  async submit(input: GoalSubmitInput): Promise<unknown> {
    if (this.disposed || !this.ledger || !this.store)
      throw new Error("Hosted Goal is not configured");
    if (this.deps.modeBlocked())
      throw Object.assign(new Error("Plan/UI and Goal are mutually exclusive"), {
        reasonCode: "guard.planGoalMutuallyExclusive",
      });
    if (this.stopping) throw new Error("Goal admission cancelled");
    const generation = this.generation;
    return this.ledger.trackAdmission(
      admitGoalInput(input, {
        current: () => this.current(generation),
        cleared: () => generation <= this.clearedGeneration,
        queue: this.deps.queue,
        pi: this.deps.pi,
        ledger: this.ledger,
        sequence: ++this.admissionSeq,
        busy: this.busy,
        ensureSession: this.ensureSession!,
        prepare: () => {
          const operation = {};
          this.operation = operation;
          return () => {
            if (this.operation === operation) this.operation = undefined;
          };
        },
        publish: () => this.publish(),
        wake: () => this.wake(),
        recheckQueue: () => void this.deps.bridge.drainNext().catch(this.deps.error),
        start: (normalized, intent, consumer) => this.start(normalized, intent, consumer),
      }),
    );
  }

  private async start(
    input: GoalSubmitInput,
    intent: ConversationInputIntent,
    consumer: NonNullable<GoalSubmitInput["consumer"]>,
  ) {
    this.invalidate(true);
    const generation = this.generation;
    this.nextAction = undefined;
    return startGoalExecution(input, intent, consumer, {
      bridge: this.deps.bridge,
      pi: this.deps.pi,
      current: () => this.current(generation),
      ready: () =>
        this.mutate(async () => {
          if (!this.current(generation)) throw new Error("Goal admission cancelled");
          this.target = await this.store!.setTarget({
            sessionID: this.sessionID,
            objective: input.text,
            status: "active",
          });
          this.publish();
          return this.target;
        }),
      beginRun: () => this.beginRun(intent.queueItemId),
      pause: () => this.mutate(() => this.pauseRun()),
    });
  }

  notePersisted(input: PiInputIdentity, messageId: string): void {
    if (input.conversationInputIntent?.kind !== "sendGoalCommand" || !this.ledger) return;
    void this.ledger.notePersisted(input, messageId).catch(this.deps.error);
  }

  onEvent(event: PiHostEvent): void {
    if (this.disposed) return;
    if (
      event.type === "agent_start" &&
      this.target?.status === "active" &&
      !this.stopping &&
      !this.runs?.current
    )
      void this.beginRun().catch(this.deps.error);
    this.runs?.observe(event);
    if (event.type === "agent_settled" || (event.type === "agent_end" && !event.willRetry))
      this.settle();
  }
  private async beginRun(sourceInputId?: string): Promise<void> {
    const generation = this.generation;
    await this.runs?.start(generation, () => this.current(generation), sourceInputId);
  }
  private async pauseRun(verification?: TargetCompletionVerificationPayload): Promise<void> {
    await this.runs?.finish("paused");
    if (this.target?.status === "active")
      this.target = await this.store!.updateTargetStatus({
        sessionID: this.sessionID,
        status: "paused",
      });
    if (verification) await this.facts?.save({ ...verification, status: "cancelled" });
    this.publish();
  }
  private settle(): void {
    const run = this.runs?.current;
    if (!run || this.settling) return;
    const pending = (async () => {
      await this.deps.pi.waitTurn?.();
      await run.started;
      await this.ledger!.waitForPromotion().catch(() => {
        run.failed = true;
      });
      await this.mutate(async () => {
        if (this.runs?.current !== run) return;
        await this.runs?.finish(run.failed ? "paused" : undefined);
        if (this.current(run.generation) && !run.failed) this.needsVerification = true;
        this.publish();
      });
    })();
    this.settling = pending;
    void pending.catch(this.deps.error).finally(() => {
      if (this.settling === pending) this.settling = undefined;
      this.wake();
    });
  }

  private invalidate(preservePreparation = false): void {
    // 同 target pause→resume 也换 generation；忽略 AbortSignal 的旧 verifier 不能写回新运行。
    this.generation += 1;
    this.verifier?.abort();
    this.verifier = undefined;
    this.verificationStart = undefined;
    if (!preservePreparation) this.operation = undefined;
    this.needsContinuation = false;
    this.needsVerification = false;
  }
  async clear(input: Parameters<HostedGoalCapability["clear"]>[0]): Promise<void> {
    if (this.disposed || !this.store || !this.ledger)
      throw new Error("Hosted Goal is not configured");
    assertGoalClearScope(input, this.target, this.deps.queue);
    const verification = this.verificationStart;
    this.clearedGeneration = this.generation;
    this.stopping += 1;
    this.invalidate();
    try {
      await clearHostedGoal(input, {
        ...this.deps,
        sessionID: this.sessionID,
        store: this.store,
        ledger: this.ledger,
        ownsWork: () => this.runs?.current?.targetID === input.expectedTargetId,
        mutate: (action) => this.mutate(action),
        settle: () => this.pauseRun(verification),
        commit: () => {
          this.target = null;
          this.nextAction = undefined;
          this.publish();
        },
      });
    } finally {
      this.stopping -= 1;
    }
    void this.deps.bridge.drainNext().catch(this.deps.error);
  }
  async pause(): Promise<void> {
    const verification = this.verificationStart;
    this.stopping += 1;
    this.invalidate();
    try {
      this.deps.beforeAbort?.();
      await this.deps.pi.abort();
      await this.mutate(() => this.pauseRun(verification));
    } finally {
      this.stopping -= 1;
    }
  }
  async resume(): Promise<void> {
    if (this.disposed || !this.store) return;
    if (this.deps.modeBlocked())
      throw Object.assign(new Error("Goal mode conflict"), {
        reasonCode: "guard.planGoalMutuallyExclusive",
      });
    const generation = this.generation;
    await this.mutate(async () => {
      const target = await this.store!.readTarget({ sessionID: this.sessionID });
      if (!target || ["complete", "budget_limited", "active"].includes(target.status)) return;
      await this.ledger?.retryPromotion();
      if (!this.current(generation)) return;
      this.invalidate();
      this.target = await this.store!.updateTargetStatus({
        sessionID: this.sessionID,
        status: "active",
      });
      this.needsContinuation = true;
      this.publish();
    });
    this.wake(true);
  }
  dispose(): void {
    this.disposed = true;
    this.invalidate();
    this.runs?.dispose();
  }
  wake(explicit = false): void {
    if (
      this.disposed ||
      this.busy ||
      this.target?.status !== "active" ||
      piSessionBusy(this.deps.pi) ||
      this.deps.hasBackgroundWork() ||
      (!explicit && !this.deps.queue.canAutoDrain)
    )
      return;
    if (!this.needsVerification && !this.needsContinuation) return;
    const generation = this.generation;
    const operation = {};
    this.operation = operation;
    void this.drive(generation, explicit)
      .catch(async (error) => {
        if (!this.current(generation)) return;
        this.deps.error(error);
        await this.mutate(async () => {
          if (!this.current(generation)) return;
          await this.pauseRun();
        });
      })
      .finally(() => {
        if (this.operation !== operation) return;
        this.operation = undefined;
        if (this.deps.queue.canAutoDrain && !this.deps.hasBackgroundWork())
          void this.deps.bridge.drainNext().catch(this.deps.error);
      });
  }
  private async drive(generation: number, explicit: boolean): Promise<void> {
    const { queue, pi } = this.deps;
    if (queue.snapshot().items.length > 0) return;
    if (this.needsVerification) {
      this.needsVerification = false;
      const controller = new AbortController();
      this.verifier = controller;
      const started = this.facts!.next(this.target!);
      this.verificationStart = started;
      await this.mutate(async () => {
        if (await this.refreshTarget(generation, started.targetId)) {
          await this.facts!.save(started);
          this.publish();
        }
      });
      if (!this.current(generation)) return;
      const { result, failed } = await this.facts!.verify(pi, this.target!, controller.signal);
      if (!this.current(generation) || controller.signal.aborted) return;
      await this.mutate(async () => {
        if (!(await this.refreshTarget(generation, started.targetId))) return;
        await this.facts!.save(completedVerification(started, result, failed));
        if (!this.current(generation)) return;
        this.verifier = undefined;
        this.verificationStart = undefined;
        if (result.passed)
          this.target = await this.store!.updateTargetStatus({
            sessionID: this.sessionID,
            status: "complete",
          });
        else if (!result.nextAction?.trim())
          this.target = await this.store!.updateTargetStatus({
            sessionID: this.sessionID,
            status: "paused",
          });
        else {
          this.nextAction = result;
          this.needsContinuation = true;
        }
        this.publish();
      });
    }
    if (
      !this.current(generation) ||
      this.target?.status !== "active" ||
      !this.needsContinuation ||
      this.deps.hasBackgroundWork() ||
      queue.snapshot().items.length > 0 ||
      (!explicit && !queue.canAutoDrain)
    )
      return;
    const consumer = queue.tryAcquireConsumer();
    if (!consumer) return;
    try {
      this.needsContinuation = false;
      await continueGoalExecution(pi, this.target, this.nextAction, {
        current: () => this.current(generation),
        beginRun: () => this.beginRun(),
      });
    } finally {
      consumer.release();
    }
  }
}
