import type { SessionGoal, TurnInputIntentMetadata } from "@picode/contracts";
import type { QueueConsumerClaim } from "@picode/pi-host";
import { legacyApp, sessionIdOf } from "./session-owner.js";
import type {
  V4CommandCoreHost,
  V4SessionRecordView,
} from "../picode-protocol-v4/commands/types.js";

/** Canonical first-input fallback shared by durable admission and Goal execution. */
export function goalInitialInputText(payload: {
  text: string;
  initialInputText?: string;
  displayText?: string;
}): string {
  return payload.initialInputText ?? (payload.displayText?.trim() || payload.text.trim());
}

/** Hosted Goal 生命周期归 Pi Host；Core 仅服务已有 legacy session。 */
export function readSessionGoal(record: V4SessionRecordView): Promise<SessionGoal | null> {
  return record.hosted ? record.hosted.goal.read() : legacyApp(record).readTarget();
}

export async function hasUnfinishedOrQueuedGoal(
  host: V4CommandCoreHost,
  record: V4SessionRecordView,
): Promise<boolean> {
  const goal = await readSessionGoal(record);
  return (
    record.hosted?.goal.blocksModes === true ||
    (goal !== null && goal.status !== "complete") ||
    (record.hosted?.queue.snapshot().items.some((item) => item.kind === "sendGoalCommand") ??
      false) ||
    (host.hasQueueItemKind?.(sessionIdOf(record), "sendGoalCommand") ?? false)
  );
}

export async function submitHostedGoal(
  record: V4SessionRecordView,
  input: {
    objective: string;
    inputId: string;
    displayText?: string;
    intent?: TurnInputIntentMetadata;
    consumer?: QueueConsumerClaim;
    requireIdle?: boolean;
  },
): Promise<void> {
  if (!record.hosted) throw new Error("Hosted Goal requires a hosted session");
  if (record.restoreWarning) throw new Error(record.restoreWarning.message);
  const intent = input.intent;
  // 原因：HostedSession 不支持 Core target API；首发和队列提升必须交给同一 Host owner，
  // 且不能用提升命令身份覆盖原 durable input 的 command/client/queue 身份。
  await record.hosted.goal.submit({
    sourceCommandId: intent?.sourceCommandId ?? input.inputId,
    clientId: intent?.clientId ?? "cli",
    text: input.objective,
    initialInputText: intent?.initialInputText ?? input.objective,
    ...(input.displayText ? { displayText: input.displayText } : {}),
    ...(intent ? { intent } : {}),
    ...(intent?.attachmentRefs ? { attachments: [...intent.attachmentRefs] } : {}),
    ...(intent?.sharedContextRefs ? { sharedContextRefs: [...intent.sharedContextRefs] } : {}),
    ...(intent?.modelSelection
      ? {
          modelSelection: {
            providerId: intent.modelSelection.providerId,
            modelId: intent.modelSelection.modelId,
            thought: intent.modelSelection.options?.reasoningLevel,
          },
        }
      : {}),
    ...(input.consumer ? { consumer: input.consumer } : {}),
    ...(input.requireIdle !== undefined ? { requireIdle: input.requireIdle } : {}),
  });
}
