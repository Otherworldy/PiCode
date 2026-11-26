import type { MessageId, MessageProjectionAnchor, TraceContext } from "../deps.js";
import type { AgentRuntimeInternal } from "../internal.js";

/**
 * 在 TurnComplete 对订阅者可见前，把 fork 所需的历史事实固定到最终 assistant。
 * productTurnId 属于 bootstrap 投影域，这里只固定 core 权威的 raw message segment；
 * resolver 会用 projection candidate 补 productTurnId，禁止 core 复制 `~qN` 算法。
 */
export async function persistStableForkCompletionBoundary(
  runtime: AgentRuntimeInternal,
  input: {
    boundaryMessageId: MessageId;
    startMessageId: MessageId;
    historyRoundCount: number;
    traceContext: TraceContext;
  },
): Promise<void> {
  const store = runtime.sessionStore;
  if (!store) return;

  const messages = await store.messages({ sessionID: runtime.sessionId });
  const boundaryIndex = messages.findLastIndex(
    (message) =>
      message.info.id === input.boundaryMessageId &&
      message.info.role === "assistant" &&
      !message.info.error &&
      message.info.time.completed !== undefined,
  );
  const startIndex = messages.findLastIndex(
    (message, index) =>
      index <= boundaryIndex && message.info.id === input.startMessageId,
  );
  const boundary = messages[boundaryIndex];
  if (
    startIndex < 0 ||
    boundaryIndex < startIndex ||
    boundary?.info.role !== "assistant" ||
    boundary.info.error ||
    boundary.info.time.completed === undefined
  ) {
    // 兼容只实现部分 SessionStorePort 的旧 adapter/test double，以及 turn 收口前被
    // edit/rewind 改写的 transcript。没有 exact segment 就不写伪 anchor，resolver
    // 仍按 legacy 无歧义规则裁决。
    return;
  }

  const orderedMessageIds = messages
    .slice(startIndex, boundaryIndex + 1)
    .map((message) => message.info.id);

  const anchor: MessageProjectionAnchor = {
    ...boundary.info.anchor,
    ...(input.traceContext.turnId ? { turnId: input.traceContext.turnId } : {}),
    historyRoundCount: input.historyRoundCount,
    orderedMessageIds,
    boundaryMessageId: input.boundaryMessageId,
  };
  await store.saveMessage({ ...boundary.info, anchor });
}
