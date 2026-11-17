import type { MessageId, SessionId, TurnInputIntentMetadata } from "@picode/contracts";
import { conversationInputIntentSchema, type QueueItem } from "@picode/shared/picode-protocol-v4";
import type { GoalSessionStorePort, GoalSubmitInput } from "./goal-capability.js";
import type { PiInputIdentity } from "./types.js";

/** Goal 只写输入账本；用户消息始终以 Pi JSONL 为准。 */
export class GoalInputLedger {
  private admissions = new Set<Promise<unknown>>();
  private cancellations = new Set<string>();
  private promotionTail: Promise<void> = Promise.resolve();
  private promotion?: { input: PiInputIdentity; messageId: string; result: Promise<void> };
  constructor(
    readonly sessionID: SessionId,
    readonly store: GoalSessionStorePort,
  ) {}

  async trackAdmission<T>(pending: Promise<T>): Promise<T> {
    this.admissions.add(pending);
    try {
      return await pending;
    } finally {
      this.admissions.delete(pending);
    }
  }

  async waitForAdmissions(): Promise<void> {
    await Promise.allSettled(this.admissions);
    if (this.cancellations.size) throw new Error("Goal input cancellation did not commit");
  }

  async retryCancellations(): Promise<void> {
    for (const id of this.cancellations) await this.cancelUnexecuted(id);
  }

  async cancelUnexecuted(id: string): Promise<void> {
    // 取消写失败保留原身份；显式关闭重试时不能遗失已落库、尚未入队的 admission。
    this.cancellations.add(id);
    await this.promotionTail;
    const persisted = this.promotion?.input.conversationInputIntent?.queueItemId === id;
    const existing = await this.store.getSessionInputById?.(id);
    if (existing?.sessionID !== this.sessionID || existing.kind !== "sendGoalCommand")
      throw new Error("fault.command.inputIdentityMismatch");
    if (existing.status === "admitted" && !persisted) {
      if (!this.store.settleSessionInput) throw new Error("Goal input settlement unavailable");
      await this.store.settleSessionInput({
        id,
        sessionID: this.sessionID,
        status: "cancelled",
        reason: "user_removed",
      });
      const committed = await this.store.getSessionInputById?.(id);
      if (committed?.status !== "cancelled")
        throw new Error("Goal input cancellation did not commit");
    }
    this.cancellations.delete(id);
  }

  async admit(input: GoalSubmitInput, delivery: "startNow" | "queue", sequence: number) {
    const original = input.intent;
    const existing = await this.store.getSessionInputById?.(
      original?.queueItemId ?? `queue_${input.sourceCommandId}`,
    );
    const stored = existing
      ? conversationInputIntentSchema.parse(existing.payload.conversationInputIntent)
      : undefined;
    const intent = conversationInputIntentSchema.parse({
      sourceCommandId: input.sourceCommandId,
      clientId: input.clientId,
      queueItemId: original?.queueItemId ?? `queue_${input.sourceCommandId}`,
      kind: "sendGoalCommand",
      text: input.text,
      initialInputText: input.initialInputText,
      attachments: input.attachments ?? original?.attachmentRefs ?? [],
      ...(input.sharedContextRefs ? { sharedContextRefs: input.sharedContextRefs } : {}),
      ...(original?.modelSelection
        ? { modelSelection: original.modelSelection }
        : input.modelSelection
          ? {
              modelSelection: {
                providerId: input.modelSelection.providerId,
                modelId: input.modelSelection.modelId,
                ...(input.modelSelection.thought
                  ? { options: { reasoningLevel: input.modelSelection.thought } }
                  : {}),
              },
            }
          : {}),
      ...(!original?.modelSelection && !input.modelSelection && stored?.modelSelection
        ? { modelSelection: stored.modelSelection }
        : {}),
      ...((original?.mode ?? stored?.mode) ? { mode: original?.mode ?? stored?.mode } : {}),
      ...((original?.planEnabled ?? stored?.planEnabled) !== undefined
        ? { planEnabled: original?.planEnabled ?? stored?.planEnabled }
        : {}),
      ...(original?.source ? { source: original.source } : {}),
      ...(original?.provenance ? { provenance: original.provenance } : {}),
      delivery: {
        requested: original?.requestedDelivery ?? delivery,
        admitted: original?.admittedDelivery ?? delivery,
      },
      order: {
        admissionSeq: original?.admissionSeq ?? sequence,
        ...(original?.queuePosition !== undefined ? { queuePosition: original.queuePosition } : {}),
      },
      steer: { state: "notRequested" },
      dispatch: { state: "admitted" },
      admittedAt: original?.admittedAt ?? Date.now(),
    });
    if (existing && stored) {
      const facts = (value: typeof intent) =>
        JSON.stringify({
          sourceCommandId: value.sourceCommandId,
          clientId: value.clientId,
          queueItemId: value.queueItemId,
          kind: value.kind,
          text: value.text,
          initialInputText: value.initialInputText,
          attachments: value.attachments,
          sharedContextRefs: value.sharedContextRefs,
          modelSelection: value.modelSelection,
          mode: value.mode,
          planEnabled: value.planEnabled,
          source: value.source,
        });
      if (existing.sessionID !== this.sessionID || facts(stored) !== facts(intent))
        throw new Error(
          `fault.command.inputIdentityMismatch: ${Object.keys(JSON.parse(facts(intent)))
            .filter(
              (key) =>
                JSON.stringify(JSON.parse(facts(stored))[key]) !==
                JSON.stringify(JSON.parse(facts(intent))[key]),
            )
            .join(",")}`,
        );
      if (existing.status !== "admitted" && existing.status !== "promoted")
        throw new Error("Goal input is already settled");
      return { intent: stored, promoted: existing.status === "promoted" };
    }
    if (!this.store.saveSessionInput) throw new Error("Goal input ledger unavailable");
    await this.store.saveSessionInput({
      id: intent.queueItemId,
      sessionID: this.sessionID,
      kind: intent.kind,
      delivery: intent.delivery.admitted,
      payload: { text: intent.text, conversationInputIntent: intent },
    });
    return { intent, promoted: false };
  }

  notePersisted(input: PiInputIdentity, messageId: string): Promise<void> {
    const previous = this.promotion;
    const pending = this.promotionTail.then(() => this.promote(input, messageId));
    // 调度尾链可恢复；同一输入的失败保留到显式重试，不能被重复通知掩盖。
    this.promotionTail = pending.catch(() => undefined);
    const sameInput =
      previous?.input.conversationInputIntent?.queueItemId ===
        input.conversationInputIntent?.queueItemId && previous?.messageId === messageId;
    const result = sameInput
      ? Promise.all([previous!.result, pending]).then(() => undefined)
      : pending;
    this.promotion = { input, messageId, result };
    return result;
  }

  async waitForPromotion(): Promise<void> {
    await this.promotion?.result;
  }

  async retryPromotion(): Promise<void> {
    const promotion = this.promotion;
    if (!promotion) return;
    try {
      await promotion.result;
    } catch {
      // 仅显式恢复重试 JSONL 中同一条输入的确认，不再发送用户消息。
      if (this.promotion !== promotion) return this.waitForPromotion();
      this.promotion = undefined;
      await this.notePersisted(promotion.input, promotion.messageId);
    }
  }

  async promote(input: PiInputIdentity, messageId: string): Promise<void> {
    const intent = input.conversationInputIntent;
    if (intent?.kind !== "sendGoalCommand") return;
    const existing = await this.store.getSessionInputById?.(intent.queueItemId);
    const admitted = conversationInputIntentSchema.safeParse(
      existing?.payload.conversationInputIntent,
    );
    if (
      !existing ||
      existing.sessionID !== this.sessionID ||
      !admitted.success ||
      admitted.data.sourceCommandId !== input.sourceCommandId ||
      admitted.data.clientId !== input.clientId
    )
      throw new Error("fault.command.inputIdentityMismatch");
    if (existing.status === "promoted") {
      if (existing.promotedMessageID !== messageId)
        throw new Error("fault.command.inputIdentityMismatch");
      return;
    }
    if (!this.store.markSessionInputPromoted)
      throw new Error("fault.command.inputPromotionUnavailable");
    await this.store.markSessionInputPromoted({
      id: intent.queueItemId,
      sessionID: this.sessionID,
      promotedMessageID: messageId as MessageId,
    });
    const committed = await this.store.getSessionInputById?.(intent.queueItemId);
    if (committed?.status !== "promoted" || committed.promotedMessageID !== messageId)
      throw new Error("fault.command.inputPromotionNotCommitted");
  }
}

export function goalQueueInput(
  item: QueueItem,
  consumer: GoalSubmitInput["consumer"],
): GoalSubmitInput {
  const metadata: TurnInputIntentMetadata = {
    sourceCommandId: item.sourceCommandId,
    clientId: item.clientId,
    queueItemId: item.queueItemId,
    kind: "sendGoalCommand",
    initialInputText: item.initialInputText ?? item.text,
    admissionSeq: item.order.admissionSeq,
    admittedAt: item.admittedAt,
    requestedDelivery: item.delivery.requested,
    admittedDelivery: item.delivery.admitted,
    attachmentRefs: item.attachments,
    ...(item.source ? { source: item.source } : {}),
    ...(item.provenance ? { provenance: item.provenance } : {}),
    ...(item.sharedContextRefs ? { sharedContextRefs: item.sharedContextRefs } : {}),
    ...(item.modelSelection ? { modelSelection: item.modelSelection } : {}),
    ...(item.mode ? { mode: item.mode } : {}),
    ...(item.planEnabled !== undefined ? { planEnabled: item.planEnabled } : {}),
  };
  return {
    sourceCommandId: item.sourceCommandId,
    clientId: item.clientId,
    text: item.text,
    initialInputText: item.initialInputText ?? item.text,
    attachments: item.attachments,
    sharedContextRefs: item.sharedContextRefs,
    intent: metadata,
    consumer,
    requireIdle: true,
    ...(item.modelSelection
      ? {
          modelSelection: {
            providerId: item.modelSelection.providerId,
            modelId: item.modelSelection.modelId,
            thought: item.modelSelection.options?.reasoningLevel,
          },
        }
      : {}),
  };
}
