import type { SessionGoal, SessionStorePort, TurnInputIntentMetadata } from "@picode/contracts";
import type { AttachmentRef } from "@picode/shared/picode-protocol-v4";
import type { QueueConsumerClaim } from "./host-queue.js";
import type { SubmissionModel } from "./command-bridge.js";

export type GoalSessionStorePort = Pick<
  SessionStorePort,
  | "readTarget"
  | "setTarget"
  | "createTarget"
  | "updateTargetStatus"
  | "startTargetRun"
  | "heartbeatTargetRun"
  | "finishTargetRun"
  | "recoverInterruptedTargetRun"
  | "accountTargetUsage"
  | "updateTargetSummaryTitle"
  | "clearTarget"
  | "saveSessionInput"
  | "promoteSessionInput"
  | "listSessionInputs"
  | "getSessionInputById"
  | "markSessionInputPromoted"
  | "settleSessionInput"
  | "saveSessionEntry"
  | "sessionEntries"
>;

export interface GoalSubmitInput {
  sourceCommandId: string;
  clientId: string;
  text: string;
  initialInputText: string;
  displayText?: string;
  attachments?: AttachmentRef[];
  sharedContextRefs?: TurnInputIntentMetadata["sharedContextRefs"];
  /** Preserve the original durable admission identity and sequence through typed queue drain. */
  intent?: TurnInputIntentMetadata;
  modelSelection?: SubmissionModel;
  consumer?: QueueConsumerClaim;
  requireIdle?: boolean;
}

export interface HostedGoalCapability {
  readonly blocksModes?: boolean;
  configure(input: { store: GoalSessionStorePort; ensureSession: () => Promise<void> }): void;
  submit(input: GoalSubmitInput): Promise<unknown>;
  clear(input: {
    expectedTargetId: string | null;
    expectedQueuedGoalItemIds: string[];
  }): Promise<void>;
  pause(): Promise<unknown>;
  resume(): Promise<unknown>;
  read(): Promise<SessionGoal | null>;
  restore(): Promise<void>;
}
