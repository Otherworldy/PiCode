import {
  formatGoalContinuationPrompt,
  formatGoalStateForModel,
  normalizeGoalObjective,
  type SessionGoal,
} from "@picode/contracts";
import type { ConversationInputIntent, QueueItem } from "@picode/shared/picode-protocol-v4";
import { piSessionBusy, type CommandBridge } from "./command-bridge.js";
import type { GoalSubmitInput } from "./goal-capability.js";
import type { GoalInputLedger } from "./goal-input-ledger.js";
import type { HostQueue, QueueConsumerClaim } from "./host-queue.js";
import type { PiSessionPort } from "./types.js";

/** 同一 admission 路径服务首发、busy 入队及携带原 consumer 的 typed promotion。 */
export async function admitGoalInput(
  input: GoalSubmitInput,
  owner: {
    queue: HostQueue;
    pi: PiSessionPort;
    ledger: GoalInputLedger;
    sequence: number;
    busy: boolean;
    current(): boolean;
    cleared(): boolean;
    ensureSession(): Promise<void>;
    prepare(): () => void;
    publish(): void;
    wake(): void;
    recheckQueue(): void;
    start(
      input: GoalSubmitInput,
      intent: ConversationInputIntent,
      consumer: QueueConsumerClaim,
    ): Promise<unknown>;
  },
): Promise<unknown> {
  const busy = () =>
    Object.assign(new Error("Goal requires an idle queue consumer"), {
      reasonCode: "guard.queuePromotionBusy",
    });
  const normalized = { ...input, text: normalizeGoalObjective(input.text) };
  const { queue, pi } = owner;
  if (input.consumer && !queue.ownsConsumer(input.consumer)) throw busy();
  const consumer = input.consumer ?? queue.tryAcquireConsumer();
  const queued =
    !consumer ||
    owner.busy ||
    piSessionBusy(pi) ||
    (!input.requireIdle && queue.snapshot().items.length > 0);
  if (input.requireIdle && queued) {
    if (!input.consumer) consumer?.release();
    throw busy();
  }
  const releasePreparation = queued ? undefined : owner.prepare();
  try {
    await owner.ensureSession();
    if (!owner.current()) throw new Error("Goal admission cancelled");
    const admitted = await owner.ledger.admit(
      normalized,
      queued ? "queue" : "startNow",
      owner.sequence,
    );
    // 持久化期间关闭/暂停可能已经失效本次 admission，queued 分支也必须先裁决。
    if (!owner.current()) {
      if (owner.cleared() && !admitted.promoted)
        await owner.ledger.cancelUnexecuted(admitted.intent.queueItemId);
      throw new Error("Goal admission cancelled");
    }
    if (admitted.promoted) return { kind: "duplicate" };
    if (
      !input.requireIdle &&
      queue.snapshot().items.some((item) => item.sourceCommandId === input.sourceCommandId)
    )
      return { kind: "queued", queueItemId: admitted.intent.queueItemId };
    if (queued) {
      const item: QueueItem = { ...admitted.intent, dispatch: { state: "queued" } };
      queue.enqueue(item);
      owner.publish();
      return { kind: "queued", queueItemId: item.queueItemId };
    }
    if (!owner.current()) throw new Error("Goal admission cancelled");
    const selected = admitted.intent.modelSelection;
    try {
      return await owner.start(
        {
          ...normalized,
          ...(selected
            ? {
                modelSelection: {
                  providerId: selected.providerId,
                  modelId: selected.modelId,
                  thought: selected.options?.reasoningLevel,
                },
              }
            : {}),
        },
        admitted.intent,
        consumer!,
      );
    } catch (error) {
      if (!owner.current() && owner.cleared())
        await owner.ledger.cancelUnexecuted(admitted.intent.queueItemId);
      throw error;
    }
  } finally {
    releasePreparation?.();
    if (!input.consumer) consumer?.release();
    owner.wake();
    // 账本 await 期间上一轮可能已错过唯一 idle 通知；释放 consumer 后重新裁决队列。
    owner.recheckQueue();
  }
}

/** 模型/附件准备与实际 prompt 共用同一 consumer 和 generation。 */
export async function startGoalExecution(
  input: GoalSubmitInput,
  intent: ConversationInputIntent,
  consumer: QueueConsumerClaim,
  owner: {
    bridge: CommandBridge;
    pi: PiSessionPort;
    current(): boolean;
    ready(): Promise<SessionGoal | null>;
    beginRun(): Promise<void>;
    pause(): Promise<void>;
  },
): Promise<unknown> {
  try {
    await owner.bridge.startGoal(
      { ...input, consumer },
      async () => {
        if (!owner.current()) throw new Error("Goal admission cancelled");
        const target = await owner.ready();
        if (!owner.current()) throw new Error("Goal admission cancelled");
        if (!owner.pi.goalContext) throw new Error("Pi Goal context capability unavailable");
        await owner.pi.goalContext(formatGoalStateForModel(target));
        if (!owner.current()) throw new Error("Goal admission cancelled");
        await owner.beginRun();
      },
      () => owner.current(),
      {
        sourceCommandId: input.sourceCommandId,
        clientId: input.clientId,
        attachments: input.attachments,
        conversationInputIntent: intent,
      },
    );
    return { kind: "prompt" };
  } catch (error) {
    if (owner.current()) await owner.pause();
    throw error;
  }
}

/** 显式恢复和自动续轮均先重申当前目标；关闭写入成功但 clearTarget 失败时也不能沿用无目标状态。 */
export async function continueGoalExecution(
  pi: PiSessionPort,
  target: SessionGoal,
  nextAction: Parameters<typeof formatGoalContinuationPrompt>[1],
  owner: { current(): boolean; beginRun(): Promise<void> },
): Promise<void> {
  if (!pi.goalContext || !pi.goalContinue)
    throw new Error("Pi hidden Goal continuation unavailable");
  await pi.goalContext(formatGoalStateForModel(target));
  if (!owner.current()) return;
  await owner.beginRun();
  if (owner.current())
    await pi.goalContinue(formatGoalContinuationPrompt(target, nextAction), owner.current);
}
