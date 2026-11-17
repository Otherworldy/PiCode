import {
  SessionEventType,
  createChildTraceContext,
  createMessageId,
  createTurnId,
} from "../deps.js";
import type {
  MessageId,
  SyntheticUserMessageSource,
  TraceContext,
  TurnInputIntentMetadata,
  TurnAttachment,
} from "../deps.js";
import type { ResolvedTurnAttachment } from "../types.js";
import { buildUserContentFromTurn, resolveTurnAttachments } from "../helpers/index.js";
import { realUserRuntimeMetadata } from "../../agent/message-history.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { maybeStartGoalSummaryTitleGeneration } from "./goal-summary-title.js";
import { maybeStartSessionTitleGeneration } from "./session-title.js";

/**
 * controlOnly 用户轮的公共边界（`/goal` 外部 query 使用）。
 *
 * 两条入口都不走普通 `executeTurn`，却都要落一条**用户可见、role=user** 的持久消息、把它喂进
 * runtime history（模型下一回合看得到）、再补一组无模型输出的完整 turn 边界
 * （`TurnStarted{executionKind:"controlOnly"}` + `TurnComplete{response:""}`）——否则 live
 * ProductProjection 收不到 TurnStarted，query 要等冷恢复才现身，且 0ms 控制轮会被 modelChange
 * marker 误显示成「已工作 1 秒」。这条消息**怎么落**与标题/后续副作用各由 `persistMessage`
 * 回调与 `afterTurnBoundary` 回调注入。
 */
export async function emitControlOnlyUserTurn(
  this: AgentRuntimeInternal,
  options: {
    messageId: MessageId;
    /** `ensureSessionPersisted` 的首输入标题种子（/goal 用规范化 objective，启动用工作流名）。 */
    titleInput: string;
    /** 进 runtime history 的可见文本（模型下一回合读它）。 */
    historyText: string;
    /** `TurnStarted.input`（旧客户端 / TUI 的降级呈现）。 */
    turnInput: string;
    traceContext: TraceContext;
    inputId?: string;
    inputSource?: SyntheticUserMessageSource;
    intent?: TurnInputIntentMetadata;
    attachments?: ResolvedTurnAttachment[];
    /** 落这条 user message（真实或 synthetic）——两条路径的唯一实质差异。 */
    persistMessage: () => Promise<MessageId | void>;
    /** 会话首次落库后、turnNumber 推进前的可选副作用（标题 sidecar 等）。 */
    afterTurnBoundary?: (messageId: MessageId) => void;
  },
): Promise<MessageId> {
  const { messageId, traceContext } = options;
  // /goal 入口可能早于首次 turn 写入 runtime history；如果先 addUser，
  // 后续 lazy context init 会重建 messageHistory 并冲掉这条真实用户 query。
  await this.ensureContextInitialized(traceContext);
  await this.ensureSessionPersisted(options.titleInput, traceContext);
  // 这类入口本身不走普通 submitPrompt，但它承载的是用户真实意图。这里同时写入
  // runtime history 和 session store，让模型上下文、桌面 continuous、手机 replayable snapshot
  // 使用同一条可见用户意图。
  const persistedMessageId = (await options.persistMessage()) ?? messageId;
  this.messageHistory.addUser(
    buildUserContentFromTurn(options.historyText, options.attachments ?? []),
    realUserRuntimeMetadata(),
  );
  // 不进入 executeTurn 的入口过去只有 transcript 落库，live ProductProjection 收不到
  // TurnStarted，导致 query 必须等冷恢复才出现。这里为这条真实用户输入补一组无模型输出的完整
  // turn 边界；后续（goal continuation / 通知驱动回合）仍会另开 turn，不会生成第二个用户气泡。
  const turnId = createTurnId();
  const turnTraceContext = createChildTraceContext(traceContext, {
    turnId,
    attributes: { turnNumber: this.turnNumber },
  });
  await this.appendEvent(
    this.createEvent(
      SessionEventType.TurnStarted,
      {
        turnNumber: this.turnNumber,
        input: options.turnInput,
        messageId: persistedMessageId,
        ...(options.inputId ? { inputId: options.inputId } : {}),
        // 可见 query 需要独立 turn 才能实时展示，但它本身不执行 Agent。缺少该状态
        // 时 modelChange marker 会让 UI 把 0ms 控制轮误显示成「已工作 1 秒」并短暂覆盖
        // session running/activeWorks。
        executionKind: "controlOnly",
        ...(options.inputSource ? { inputSource: options.inputSource } : {}),
        ...(options.intent ? { intent: options.intent } : {}),
      },
      turnTraceContext,
    ),
    turnTraceContext,
  );
  await this.appendEvent(
    this.createEvent(
      SessionEventType.TurnComplete,
      {
        response: "",
        tokenCount: 0,
        toolCallCount: 0,
        duration: 0,
        resultType: "success",
        ...(options.inputId ? { inputId: options.inputId } : {}),
      },
      turnTraceContext,
    ),
    turnTraceContext,
  );
  options.afterTurnBoundary?.(persistedMessageId);
  this.turnNumber += 1;
  this.messageHistory.setCacheMiss();
  return persistedMessageId;
}

export async function recordExternalUserPrompt(
  this: AgentRuntimeInternal,
  input: string,
  options?: {
    goalSummaryTargetID?: string;
    traceContext?: TraceContext;
    intent?: TurnInputIntentMetadata;
    attachments?: TurnAttachment[];
  },
): Promise<MessageId> {
  const traceContext = options?.traceContext ?? this.rootTraceContext;
  const canonicalInput = options?.intent?.text?.trim() || input;
  const firstInputText = options?.intent?.initialInputText ?? input;
  const sessionInputId = options?.intent?.queueItemId;
  if (sessionInputId && this.sessionStore?.getSessionInputById) {
    const existing = await this.sessionStore.getSessionInputById(sessionInputId);
    if (existing) {
      const storedIntent = existing.payload.conversationInputIntent as
        | Record<string, unknown>
        | undefined;
      const currentFacts = {
        sourceCommandId: options.intent?.sourceCommandId,
        queueItemId: options.intent?.queueItemId,
        clientId: options.intent?.clientId,
        kind: options.intent?.kind,
        text: canonicalInput,
        initialInputText: options.intent?.initialInputText,
        attachments: options.intent?.attachmentRefs ?? [],
        sharedContextRefs: options.intent?.sharedContextRefs,
      };
      const storedFacts =
        storedIntent && typeof storedIntent === "object"
          ? {
              sourceCommandId: storedIntent.sourceCommandId,
              queueItemId: storedIntent.queueItemId,
              clientId: storedIntent.clientId,
              kind: storedIntent.kind,
              text: storedIntent.text,
              initialInputText: storedIntent.initialInputText,
              attachments: storedIntent.attachments ?? [],
              sharedContextRefs: storedIntent.sharedContextRefs,
            }
          : null;
      if (JSON.stringify(currentFacts) !== JSON.stringify(storedFacts)) {
        throw new Error("Goal input conflicts with its admitted session input");
      }
      if (existing.status === "promoted") {
        if (!existing.promotedMessageID) throw new Error("Promoted Goal input has no message id");
        return existing.promotedMessageID;
      }
    }
  }
  const resolvedAttachments = await resolveTurnAttachments(options?.attachments, {
    artifactStore: this.artifactStore,
    fileSystemPort: this.fileSystemPort,
    imageProcessorPort: this.imageProcessorPort,
    sessionId: this.sessionId,
    traceContext,
    workingDirectory: this.workingDirectory,
  });
  const messageId = createMessageId();
  const persistedMessageId = await emitControlOnlyUserTurn.call(this, {
    messageId,
    titleInput: canonicalInput,
    historyText: firstInputText,
    turnInput: firstInputText,
    traceContext,
    inputId: options?.intent?.sourceCommandId,
    intent: options?.intent,
    attachments: resolvedAttachments,
    // 首次 Goal query 是用户真实输入；自动续跑 reminder 仍由 runtime 标成 model-only。
    persistMessage: () =>
      this.persistUserPrompt(
        messageId,
        firstInputText,
        resolvedAttachments.length > 0 ? resolvedAttachments : undefined,
        traceContext,
        {
          intent: options?.intent,
          sessionInputId: options?.intent?.queueItemId,
          executionKind: "controlOnly",
        },
      ),
      afterTurnBoundary: (persistedMessageId) => {
        if (persistedMessageId !== messageId) return;
        // 首条 query 必须在 turnNumber 仍为 0 时启动标题 sidecar，否则首轮 gate 会把
        // 它误判为后续 turn，只生成 goal summaryTitle 而保留 first_input session title。
        const titleGenerationStarted = maybeStartSessionTitleGeneration.call(
          this,
          canonicalInput,
          messageId,
          traceContext,
          { goalSummaryTargetID: options?.goalSummaryTargetID },
        );
        if (!titleGenerationStarted && options?.goalSummaryTargetID) {
          maybeStartGoalSummaryTitleGeneration.call(
            this,
            canonicalInput,
            options.goalSummaryTargetID,
            { traceContext },
          );
        }
      },
  });
  return persistedMessageId;
}
