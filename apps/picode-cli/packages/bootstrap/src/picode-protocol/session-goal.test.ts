import assert from "node:assert/strict";
import test from "node:test";
import type { SessionGoal, TurnInputIntentMetadata } from "@picode/contracts";
import type { GoalSubmitInput } from "@picode/pi-host";
import type { V4SessionRecordView } from "../picode-protocol-v4/commands/types.js";
import {
  goalInitialInputText,
  hasUnfinishedOrQueuedGoal,
  submitHostedGoal,
} from "./session-goal.js";

test("Goal first input has one fallback rule for mode, legacy slash, and serialized context", () => {
  assert.equal(goalInitialInputText({ text: "  objective  " }), "objective");
  assert.equal(
    goalInitialInputText({ text: "objective", displayText: "  /goal objective  " }),
    "/goal objective",
  );
  assert.equal(goalInitialInputText({ text: "objective", displayText: "  " }), "objective");
  assert.equal(
    goalInitialInputText({
      text: "objective",
      initialInputText: "original\n<context>details</context>",
    }),
    "original\n<context>details</context>",
  );
});

for (const status of ["active", "paused", "budget_limited", "complete"] as const) {
  test(`Host Goal ${status} determines mode exclusion from the runtime owner`, async () => {
    const record = {
      hosted: {
        goal: { read: async () => ({ status }) as SessionGoal },
        queue: { snapshot: () => ({ items: [] }) },
      },
    } as unknown as V4SessionRecordView;
    assert.equal(await hasUnfinishedOrQueuedGoal({}, record), status !== "complete");
  });
}

test("typed HostQueue Goal blocks mode entry before a target exists", async () => {
  const record = {
    hosted: {
      goal: { read: async () => null },
      queue: { snapshot: () => ({ items: [{ kind: "sendGoalCommand" }] }) },
    },
  } as unknown as V4SessionRecordView;
  assert.equal(await hasUnfinishedOrQueuedGoal({}, record), true);
});

test("Goal promotion forwards the original admission identity and separate first input", async () => {
  let submitted: GoalSubmitInput | undefined;
  const record = {
    hosted: {
      goal: {
        submit: async (input: GoalSubmitInput) => {
          submitted = input;
        },
      },
    },
  } as unknown as V4SessionRecordView;
  const intent: TurnInputIntentMetadata = {
    kind: "sendGoalCommand",
    text: "Canonical objective",
    initialInputText: "Original input and selected context",
    sourceCommandId: "original-command",
    queueItemId: "queue_original-command",
    clientId: "mobile-client",
    admittedAt: 123,
    admissionSeq: 7,
    requestedDelivery: "queue",
    admittedDelivery: "queue",
    modelSelection: {
      providerId: "fixture",
      modelId: "reasoner",
      options: { reasoningLevel: "high" },
    },
    attachmentRefs: [
      { ref: "artifact://fixture-file", fileName: "spec.md", mime: "text/markdown", bytes: 12 },
    ],
    sharedContextRefs: [{ kind: "shared_context_import", context_id: "shared-1" }],
  };
  await submitHostedGoal(record, { inputId: "promotion-command", objective: intent.text!, intent });
  assert.equal(submitted?.sourceCommandId, "original-command");
  assert.equal(submitted?.clientId, "mobile-client");
  assert.equal(submitted?.text, "Canonical objective");
  assert.equal(submitted?.initialInputText, "Original input and selected context");
  assert.deepEqual(submitted?.intent, intent);
  assert.deepEqual(submitted?.attachments, intent.attachmentRefs);
  assert.deepEqual(submitted?.sharedContextRefs, intent.sharedContextRefs);
  assert.deepEqual(submitted?.modelSelection, {
    providerId: "fixture",
    modelId: "reasoner",
    thought: "high",
  });
});
