import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { hostedGoalFixture } from "./hosted-goal.fixture.js";

for (const profile of ["desktop-continuous", "web-remote-replayable"] as const) {
  test(
    `real Pi SDK Goal first submit keeps command and full context (${profile})`,
    { timeout: 30_000 },
    async () => {
      const f = await hostedGoalFixture();
      const objective = "Implement the requested change";
      const initialInputText = `${objective}\n\n<composer-context>selected code</composer-context>`;
      const envelope = {
        commandId: `goal-first-${profile}`,
        clientId: profile,
        sessionId: f.hosted.sessionId,
        type: "sendGoalCommand" as const,
        payload: { text: objective, initialInputText, attachments: [f.attachment] },
        issuedAt: Date.now(),
      };
      try {
        const subscription = await f.gateway.subscribe({
          topic: `conversation/${f.hosted.sessionId}`,
          connectionId: profile,
          clientMode: profile,
        });
        assert.equal(subscription.initialFrame?.payload.kind, "snapshot");
        assert.equal(f.record.persistence, "deferred");
        const ack = await f.gateway.handleCommand(envelope);
        assert.equal(ack.status, "accepted", JSON.stringify(ack));
        await f.entered.promise;
        const goal = await f.hosted.goal.read();
        assert.equal(goal?.objective, objective);
        assert.equal(goal?.objective.includes("composer-context"), false);
        assert.equal(f.record.persistence, "immediate");
        const inputs = await f.store.listSessionInputs!({ sessionID: goal!.sessionID });
        assert.equal(inputs.length, 1);
        assert.equal(inputs[0]?.kind, "sendGoalCommand");
        assert.equal(
          inputs[0]?.payload.conversationInputIntent?.initialInputText,
          initialInputText,
        );
        assert.equal(
          inputs[0]?.payload.conversationInputIntent?.sourceCommandId,
          envelope.commandId,
        );
        assert.equal(inputs[0]?.payload.conversationInputIntent?.clientId, profile);
        assert.equal(inputs[0]?.payload.conversationInputIntent?.attachments.length, 1);
        const duplicate = await f.gateway.handleCommand(envelope);
        assert.equal(duplicate.status, "duplicate");
        assert.equal(f.prompts.length, 1);
        assert.match(f.prompts[0] ?? "", /selected code/u);
        const jsonl = await readFile(f.hosted.sessionFile, "utf8");
        const entries = jsonl
          .split(/\r?\n/u)
          .filter(Boolean)
          .map((line) => JSON.parse(line));
        const users = entries.filter(
          (entry) => entry.type === "message" && entry.message?.role === "user",
        );
        assert.equal(users.length, 1);
        assert.equal(users[0]?.message.picodeInput.sourceCommandId, envelope.commandId);
        assert.equal(users[0]?.message.picodeInput.clientId, profile);
        const snapshot = f.hosted.projector.getSnapshot();
        assert.equal(snapshot.goal?.objective, objective);
        assert.equal(snapshot.rows.window.filter((row) => row.kind === "userInput").length, 1);
        const blocked = [
          { type: "switchCollaborationMode" as const, payload: { mode: "plan" as const } },
          { type: "setUiDesignMode" as const, payload: { enabled: true } },
          { type: "sendText" as const, payload: { text: "/plan" } },
          { type: "sendText" as const, payload: { text: "/plannotator-plan-mode" } },
        ];
        for (const [index, command] of blocked.entries()) {
          const refused = await f.gateway.handleCommand({
            ...envelope,
            ...command,
            ...(await f.cas()),
            commandId: `goal-guard-${profile}-${index}`,
          });
          assert.equal(refused.reasonCode, "guard.goalModeActive", JSON.stringify(refused));
        }
        const stopped = await f.gateway.handleCommand({
          ...envelope,
          commandId: `goal-stop-${profile}`,
          type: "stop",
          payload: {},
        });
        assert.equal(stopped.status, "accepted", JSON.stringify(stopped));
        assert.equal((await f.hosted.goal.read())?.status, "paused");
      } finally {
        await f.close();
      }
    },
  );
}

test(
  "real Pi SDK busy Goal promotion retains typed objective and original input identity",
  { timeout: 30_000 },
  async () => {
    const f = await hostedGoalFixture();
    try {
      const initialAck = await f.gateway.handleCommand({
        commandId: "busy-task",
        clientId: "desktop",
        sessionId: f.hosted.sessionId,
        type: "sendText",
        issuedAt: Date.now(),
        payload: { text: "first task" },
      });
      assert.equal(initialAck.status, "accepted", JSON.stringify(initialAck));
      await f.entered.promise;
      const commandId = "goal-queued-original";
      const initialInputText =
        "Finish the Goal\n\n<composer-context>queued selection</composer-context>";
      const ack = await f.gateway.handleCommand({
        commandId,
        clientId: "desktop",
        sessionId: f.hosted.sessionId,
        type: "sendGoalCommand",
        issuedAt: Date.now(),
        payload: { text: "Finish the Goal", initialInputText, attachments: [f.attachment] },
      });
      assert.equal(ack.status, "accepted", JSON.stringify(ack));
      const item = f.hosted.queue.snapshot().items[0];
      assert.equal(item?.kind, "sendGoalCommand");
      assert.equal(item?.text, "Finish the Goal");
      assert.equal(item?.initialInputText, initialInputText);
      assert.equal(item?.sourceCommandId, commandId);
      assert.equal(item?.clientId, "desktop");
      assert.equal(item?.attachments.length, 1);
      f.hosted.queue.autoDrain = false;
      f.release.resolve();
      await f.hosted.waitTurn();
      const promoted = await f.gateway.handleCommand({
        ...(await f.cas()),
        commandId: "promote-original-goal",
        clientId: "desktop",
        sessionId: f.hosted.sessionId,
        type: "sendQueuedNow",
        issuedAt: Date.now(),
        payload: { queueItemId: item!.queueItemId },
      });
      assert.equal(promoted.status, "accepted", JSON.stringify(promoted));
      assert.equal((await f.hosted.goal.read())?.objective, "Finish the Goal");
      assert.equal(f.hosted.queue.snapshot().items.length, 0);
      assert.match(f.prompts[1] ?? "", /queued selection/u);
      const inputs = await f.store.listSessionInputs!({ sessionID: f.hosted.sessionId as never });
      const original = inputs.find((input) => input.id === item?.queueItemId);
      assert.equal(original?.payload.conversationInputIntent?.sourceCommandId, commandId);
      assert.equal(original?.payload.conversationInputIntent?.initialInputText, initialInputText);
    } finally {
      await f.close();
    }
  },
);
