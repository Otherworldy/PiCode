import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { hostedGoalFixture } from "./hosted-goal.fixture.js";

test(
  "cold Pi Host restores Goal paused, accounts only last-seen time, drops volatile queue and resumes explicitly",
  { timeout: 30000 },
  async () => {
    const f = await hostedGoalFixture();
    try {
      const ack = await f.gateway.handleCommand({
        commandId: "cold-goal",
        clientId: "desktop",
        sessionId: f.hosted.sessionId,
        type: "sendGoalCommand",
        payload: { text: "Finish cold objective" },
        issuedAt: Date.now(),
      });
      assert.equal(ack.status, "accepted");
      await f.entered.promise;
      const goal = (await f.hosted.goal.read())!;
      assert.ok(goal.activeInputId);
      const start = Date.now() - 60000;
      await f.store.startTargetRun!({
        sessionID: goal.sessionID,
        targetID: goal.targetID,
        inputID: goal.activeInputId!,
        startedAtMs: start,
      });
      await f.store.heartbeatTargetRun!({
        sessionID: goal.sessionID,
        targetID: goal.targetID,
        inputID: goal.activeInputId!,
        seenAtMs: start + 5000,
      });
      const queued = await f.gateway.handleCommand({
        commandId: "cold-queued-goal",
        clientId: "desktop",
        sessionId: f.hosted.sessionId,
        type: "sendGoalCommand",
        payload: { text: "A genuinely queued goal" },
        issuedAt: Date.now(),
      });
      assert.equal(queued.status, "accepted");
      assert.equal(f.hosted.queue.snapshot().items.length, 1);
      await f.hosted.dispose();
      f.context.sessions.delete(f.hosted.sessionId);
      const reopened = await f.registry.create({
        workspacePath: f.root,
        sessionId: f.hosted.sessionId,
      });
      reopened.goal.configure({ store: f.store, ensureSession: async () => {} });
      await reopened.goal.restore();
      const restored = (await reopened.goal.read())!;
      assert.equal(restored.targetID, goal.targetID);
      assert.equal(restored.status, "paused");
      assert.equal(restored.timeUsedSeconds, 5);
      assert.equal(restored.activeInputId, null);
      assert.equal(reopened.queue.snapshot().items.length, 0);
      assert.equal(f.prompts.length, 1);
      await assert.rejects(
        reopened.setPluginSessionMode({ pluginId: "test-mode", modeId: "design" }),
        /Unfinished Goal/,
      );
      f.pi.goalVerify = async () =>
        '{"passed":true,"reason":"resumed with original history","nextAction":""}';
      f.release.resolve();
      const completed = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          off();
          reject(new Error("Goal explicit resume did not complete"));
        }, 10000);
        const off = reopened.onDeltas(() => {
          if (reopened.projector.getSnapshot().goal?.status === "verified") {
            clearTimeout(timer);
            off();
            resolve();
          }
        });
      });
      await reopened.goal.resume();
      await completed;
      assert.equal((await reopened.goal.read())?.status, "complete");
      const entries = (await readFile(reopened.sessionFile, "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      assert.equal(
        entries.filter((entry) => entry.type === "message" && entry.message?.role === "user")
          .length,
        1,
      );
      assert.equal(
        entries.filter(
          (entry) => entry.type === "custom_message" && entry.customType === "goal-continuation",
        ).length,
        1,
      );
    } finally {
      await f.close();
    }
  },
);
