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

const sessionId = "input-promotion-session" as SessionId;
const sourceCommandId = "input-promotion-command";
const queueItemId = `queue_${sourceCommandId}`;
const inputText = "Finish the requested implementation";

function intent() {
  return conversationInputIntentSchema.parse({
    sourceCommandId,
    queueItemId,
    clientId: "desktop",
    kind: "sendText",
    text: inputText,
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

function messageParts(messageId: string, text = inputText): MessagePart[] {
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
        projectID: "input-promotion-project" as ProjectId,
        slug: "input-promotion",
        directory: root,
        title: "Input promotion",
        version: "1",
      });
      const admittedIntent = intent();
      const admittedInput = {
        id: queueItemId,
        sessionID: sessionId,
        kind: "sendText" as const,
        delivery: "startNow" as const,
        payload: {
          text: inputText,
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
            text: "different text",
            conversationInputIntent: { ...admittedIntent, text: "different text" },
          },
        }),
        /conflicts with admitted intent/u,
      );
      assert.equal(
        (await store.getSessionInputById!(queueItemId))?.payload.conversationInputIntent?.text,
        inputText,
      );

      const firstMessageId = await store.promoteSessionInput!({
        id: queueItemId,
        sessionID: sessionId,
        message: userMessage("input-message-original", {
          ...admittedIntent,
          dispatch: { state: "drained" },
        }),
        parts: messageParts("input-message-original"),
      });
      assert.equal(firstMessageId, "input-message-original");

      const replayMessageId = await store.promoteSessionInput!({
        id: queueItemId,
        sessionID: sessionId,
        message: userMessage("input-message-replay", {
          ...admittedIntent,
          dispatch: { state: "drained" },
        }),
        parts: messageParts("input-message-replay"),
      });
      assert.equal(replayMessageId, firstMessageId);

      const messages = await store.messages({ sessionID: sessionId });
      assert.deepEqual(
        messages.map((message) => String(message.info.id)),
        ["input-message-original"],
      );
      assert.equal(messages[0]?.parts.filter((part) => part.type === "file").length, 1);

      await assert.rejects(
        store.promoteSessionInput!({
          id: queueItemId,
          sessionID: sessionId,
          message: userMessage("input-message-conflict", {
            ...admittedIntent,
            dispatch: { state: "drained" },
            text: `${inputText} changed`,
          }),
          parts: messageParts("input-message-conflict", `${inputText} changed`),
        }),
        /conflicts with admitted intent/u,
      );
      await assert.rejects(
        store.promoteSessionInput!({
          id: queueItemId,
          sessionID: sessionId,
          message: userMessage("input-message-part-conflict", {
            ...admittedIntent,
            dispatch: { state: "drained" },
          }),
          parts: messageParts("input-message-part-conflict", `${inputText} changed`),
        }),
        /conflicts with admitted intent/u,
      );
      assert.deepEqual(
        (await store.messages({ sessionID: sessionId })).map((message) =>
          String(message.info.id),
        ),
        ["input-message-original"],
      );

      recoveredStore = new SqliteSessionStore({ dbPath: join(root, "session.db") });
      const recoveredMessages = await recoveredStore.messages({ sessionID: sessionId });
      const recoveredIntent = recoveredMessages[0]?.info.metadata
        ?.conversationInputIntent as { text?: string };
      assert.equal(recoveredIntent.text, inputText);
      assert.equal(recoveredMessages[0]?.parts.filter((part) => part.type === "file").length, 1);
    } finally {
      recoveredStore?.close();
      store.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});
