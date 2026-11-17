import type { MessageId, SessionId, SessionStorePort } from "@picode/contracts";
import { conversationInputIntentSchema } from "@picode/shared/picode-protocol-v4";

type RecoveryStore = Pick<
  SessionStorePort,
  "listSessionInputs" | "getSessionInputById" | "markSessionInputPromoted"
>;

function recoveryFault(reason: string): Error {
  return Object.assign(new Error(reason), { reasonCode: reason });
}

/** 冷查询只对账持久事实，不创建运行时，也不恢复 volatile queue。 */
export async function reconcileHostedGoalInputs(input: {
  store: RecoveryStore;
  sessionId: SessionId;
  readJsonl: () => Promise<string | null>;
}): Promise<void> {
  const { store, sessionId } = input;
  const admitted = (
    (await store.listSessionInputs?.({ sessionID: sessionId, status: "admitted" })) ?? []
  ).filter((record) => record.kind === "sendGoalCommand");
  if (admitted.length === 0) return;
  const content = await input.readJsonl();
  if (content === null) return;
  const goalCommands = new Set(
    admitted.map(
      (record) =>
        conversationInputIntentSchema.parse(record.payload.conversationInputIntent).sourceCommandId,
    ),
  );
  const persisted = new Map<string, { messageId: string; clientId: string }>();
  for (const line of content.split(/\r?\n/u)) {
    if (!line.trim()) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    const identity = entry?.message?.picodeInput;
    if (
      entry?.type !== "message" ||
      entry.message?.role !== "user" ||
      typeof entry.id !== "string" ||
      !entry.id ||
      typeof identity?.sourceCommandId !== "string" ||
      typeof identity?.clientId !== "string"
    )
      continue;
    if (!goalCommands.has(identity.sourceCommandId)) continue;
    const previous = persisted.get(identity.sourceCommandId);
    if (previous && (previous.messageId !== entry.id || previous.clientId !== identity.clientId))
      throw recoveryFault("fault.command.inputIdentityMismatch");
    persisted.set(identity.sourceCommandId, { messageId: entry.id, clientId: identity.clientId });
  }
  for (const record of admitted) {
    const intent = conversationInputIntentSchema.parse(record.payload.conversationInputIntent);
    const fact = persisted.get(intent.sourceCommandId);
    if (!fact) continue;
    if (fact.clientId !== intent?.clientId)
      throw recoveryFault("fault.command.inputIdentityMismatch");
    if (!store.markSessionInputPromoted || !store.getSessionInputById)
      throw recoveryFault("fault.command.inputPromotionUnavailable");
    // 原因：commands/query 可早于 bind/Goal.restore；先查 JSONL，避免误清扫已执行输入。
    await store.markSessionInputPromoted({
      id: record.id,
      sessionID: sessionId,
      promotedMessageID: fact.messageId as MessageId,
    });
    const promoted = await store.getSessionInputById(record.id);
    if (promoted?.status !== "promoted" || promoted.promotedMessageID !== fact.messageId)
      throw recoveryFault("fault.command.inputPromotionNotCommitted");
  }
}
