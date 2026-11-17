import type { SessionGoal, SessionId } from "@picode/contracts";
import type { HostedGoalCapability, GoalSessionStorePort } from "./goal-capability.js";
import type { GoalInputLedger } from "./goal-input-ledger.js";
import type { HostQueue } from "./host-queue.js";
import type { PiSessionPort } from "./types.js";

type ClearScope = Parameters<HostedGoalCapability["clear"]>[0];

export function assertGoalClearScope(
  input: ClearScope,
  target: SessionGoal | null,
  queue: HostQueue,
): void {
  const actual = queue.snapshot().items.filter((item) => item.kind === "sendGoalCommand");
  const expected = new Set(input.expectedQueuedGoalItemIds);
  if (
    (target?.targetID ?? null) !== input.expectedTargetId ||
    expected.size !== input.expectedQueuedGoalItemIds.length ||
    actual.length !== expected.size ||
    actual.some((item) => !expected.has(item.queueItemId))
  )
    throw Object.assign(new Error("Goal target or queued inputs changed"), {
      reasonCode: "guard.goalTargetChanged",
    });
}

/** 仅编排现有 owner 的退出操作；目标、队列和账本仍由原组件持有。 */
export async function clearHostedGoal(
  input: ClearScope,
  owner: {
    sessionID: SessionId;
    store: GoalSessionStorePort;
    queue: HostQueue;
    pi: PiSessionPort;
    ledger: GoalInputLedger;
    ownsWork(): boolean;
    beforeAbort?(): void;
    mutate<T>(action: () => Promise<T>): Promise<T>;
    settle(): Promise<void>;
    commit(): void;
  },
): Promise<void> {
  const check = async () => {
    const target = await owner.store.readTarget({ sessionID: owner.sessionID });
    assertGoalClearScope(input, target, owner.queue);
  };
  await owner.mutate(check);
  // 暂停或仅排队的 Goal 没有自己的 run，不能误停旁边的普通执行。
  if (owner.ownsWork()) {
    // 工具授权的 ui.wait 不响应 SDK abort；先复用 Host 的交互取消，才能等到 idle。
    owner.beforeAbort?.();
    await owner.pi.abort();
    await owner.pi.waitTurn?.();
  }
  await owner.ledger.retryCancellations();
  await owner.ledger.waitForAdmissions();
  // drain 失败会 unshift 原项；必须等整个消费交接结束，不能提前删除 reservation。
  let consumer = owner.queue.tryAcquireConsumer();
  while (!consumer) {
    await owner.queue.consumerReleased;
    consumer = owner.queue.tryAcquireConsumer();
  }
  try {
    await owner.mutate(async () => {
      await check();
      await owner.settle();
      for (const id of input.expectedQueuedGoalItemIds) await owner.ledger.cancelUnexecuted(id);
      await check();
      if (!owner.pi.goalContext) throw new Error("Pi Goal context capability unavailable");
      // 先确认隐藏上下文写入，再删 durable target；任一步失败仍能用原 scope 显式重试。
      // 空字符串不能覆盖历史里的 active Goal 指令，必须明确告知模型目标已结束。
      await owner.pi.goalContext(
        "Current session goal state (authoritative):\nNo active session goal. The user cleared the goal; continue as ordinary conversation.",
      );
      await check();
      const removed = await owner.store.clearTarget({ sessionID: owner.sessionID });
      if (input.expectedTargetId !== null && !removed)
        throw new Error("Goal target removal did not commit");
      for (const id of input.expectedQueuedGoalItemIds) {
        const item = owner.queue.snapshot().items.find((entry) => entry.queueItemId === id);
        if (item) owner.queue.consume(item.sourceCommandId);
      }
      owner.commit();
    });
  } finally {
    consumer.release();
  }
}
