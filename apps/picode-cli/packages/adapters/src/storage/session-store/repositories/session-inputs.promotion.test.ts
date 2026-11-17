import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import type {
  MessageId,
  MessageInfo,
  MessagePart,
  PartId,
  ProjectId,
  SessionId,
} from "@picode/contracts";
import { conversationInputIntentSchema } from "@picode/shared/picode-protocol-v4";
import { SqliteSessionStore } from "../sqlite-session-store.js";

const sessionId = "goal-promotion-session" as SessionId;
const sourceCommandId = "goal-promotion-command";
const queueItemId = `queue_${sourceCommandId}`;
const objective = "Finish the requested implementation";
const firstInputText = `${objective}\n\n<composer-context>selection details</composer-context>`;

function intent() {
  return conversationInputIntentSchema.parse({
    sourceCommandId,
    queueItemId,
    clientId: "desktop",
    kind: "sendGoalCommand",
    text: objective,
    initialInputText: firstInputText,
    attachments: [
      {
        ref: "artifact://attachment-1",
        fileName: "spec.md",
        mime: "text/markdown",
        bytes: 12,
      },
    ],
    delivery: { requested: "startNow", admitted: "startNow" },
    order: { admissionSeq: 0 },
    steer: { state: "notRequested" },
    dispatch: { state: "admitted" },
    admittedAt: 1,
  });
}

function userMessage(messageId: string, inputIntent = intent()): MessageInfo {
  return {
    id: messageId as MessageId,
    sessionID: sessionId,
    role: "user",
    time: { created: 10 },
    agent: "test-agent",
    semantics: {
      origin: "real_user",
      kind: "user_prompt",
      uiVisibility: "visible",
      providerVisibility: "visible",
      transcriptVisibility: "visible",
    },
    metadata: { conversationInputIntent: inputIntent },
  };
}

function messageParts(messageId: string, text = firstInputText): MessagePart[] {
  return [
    {
      id: `${messageId}-text` as PartId,
      sessionID: sessionId,
      messageID: messageId as MessageId,
      type: "text",
      text,
      time: { start: 10, end: 10 },
    },
    {
      id: `${messageId}-attachment` as PartId,
      sessionID: sessionId,
      messageID: messageId as MessageId,
      type: "file",
      mime: "text/markdown",
      filename: "spec.md",
      url: "artifact://attachment-1",
    },
  ];
}

describe("session input promotion", () => {
  it("returns the original message on exact replay and rejects conflicting text", async () => {
    const root = await mkdtemp(join(tmpdir(), "picode-session-input-promotion-"));
    const store = new SqliteSessionStore({ dbPath: join(root, "session.db") });
    let recoveredStore: SqliteSessionStore | undefined;
    try {
      await store.createSession({
        id: sessionId,
        projectID: "goal-promotion-project" as ProjectId,
        slug: "goal-promotion",
        directory: root,
        title: "Goal promotion",
        version: "1",
      });
      await store.setTarget({ sessionID: sessionId, objective, status: "active" });
      const admittedIntent = intent();
      const admittedInput = {
        id: queueItemId,
        sessionID: sessionId,
        kind: "sendGoalCommand" as const,
        delivery: "startNow" as const,
        payload: {
          text: objective,
          conversationInputIntent: admittedIntent,
          attachments: admittedIntent.attachments,
        },
      };
      await store.saveSessionInput(admittedInput);
      await assert.rejects(
        store.saveSessionInput({
          ...admittedInput,
          payload: {
            ...admittedInput.payload,
            text: "different objective",
            conversationInputIntent: { ...admittedIntent, text: "different objective" },
          },
        }),
        /conflicts with admitted intent/u,
      );
      assert.equal(
        (await store.getSessionInputById!(queueItemId))?.payload.conversationInputIntent?.text,
        objective,
      );

      const firstMessageId = await store.promoteSessionInput!({
        id: queueItemId,
        sessionID: sessionId,
        message: userMessage("goal-message-original", {
          ...admittedIntent,
          dispatch: { state: "drained" },
        }),
        parts: messageParts("goal-message-original"),
      });
      assert.equal(firstMessageId, "goal-message-original");

      const replayMessageId = await store.promoteSessionInput!({
        id: queueItemId,
        sessionID: sessionId,
        message: userMessage("goal-message-replay", {
          ...admittedIntent,
          dispatch: { state: "drained" },
        }),
        parts: messageParts("goal-message-replay"),
      });
      assert.equal(replayMessageId, firstMessageId);

      const messages = await store.messages({ sessionID: sessionId });
      assert.deepEqual(
        messages.map((message) => String(message.info.id)),
        ["goal-message-original"],
      );
      assert.equal(messages[0]?.parts.filter((part) => part.type === "file").length, 1);

      await assert.rejects(
        store.promoteSessionInput!({
          id: queueItemId,
          sessionID: sessionId,
          message: userMessage("goal-message-conflict", {
            ...admittedIntent,
            dispatch: { state: "drained" },
            initialInputText: `${firstInputText} changed`,
          }),
          parts: messageParts("goal-message-conflict", `${firstInputText} changed`),
        }),
        /conflicts with admitted intent/u,
      );
      await assert.rejects(
        store.promoteSessionInput!({
          id: queueItemId,
          sessionID: sessionId,
          message: userMessage("goal-message-part-conflict", {
            ...admittedIntent,
            dispatch: { state: "drained" },
          }),
          parts: messageParts("goal-message-part-conflict", `${firstInputText} changed`),
        }),
        /conflicts with admitted intent/u,
      );
      assert.deepEqual(
        (await store.messages({ sessionID: sessionId })).map((message) =>
          String(message.info.id),
        ),
        ["goal-message-original"],
      );

      recoveredStore = new SqliteSessionStore({ dbPath: join(root, "session.db") });
      const recoveredGoal = await recoveredStore.readTarget({ sessionID: sessionId });
      assert.equal(recoveredGoal?.objective, objective);
      assert.equal(recoveredGoal?.status, "active");
      const recoveredMessages = await recoveredStore.messages({ sessionID: sessionId });
      const recoveredIntent = recoveredMessages[0]?.info.metadata
        ?.conversationInputIntent as { initialInputText?: string };
      assert.equal(recoveredIntent.initialInputText, firstInputText);
      assert.equal(recoveredMessages[0]?.parts.filter((part) => part.type === "file").length, 1);
    } finally {
      recoveredStore?.close();
      store.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});
