import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { readPiJsonl, PiToV4Projector } from "@picode/pi-host";
import type { GoalState } from "@picode/shared/picode-protocol-v4";
import { hostedGoalFixture } from "./hosted-goal.fixture.js";

type Fixture = Awaited<ReturnType<typeof hostedGoalFixture>>;
function goalWhen(f: Fixture, predicate: (goal: GoalState | null) => boolean): Promise<void> {
  if (predicate(f.hosted.projector.getSnapshot().goal)) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      off();
      reject(new Error("Goal state did not settle"));
    }, 10000);
    const off = f.hosted.onDeltas(() => {
      if (predicate(f.hosted.projector.getSnapshot().goal)) {
        clearTimeout(timer);
        off();
        resolve();
      }
    });
  });
}
const submit = (f: Fixture, commandId = "lifecycle-goal") =>
  f.gateway.handleCommand({
    commandId,
    clientId: "desktop",
    sessionId: f.hosted.sessionId,
    type: "sendGoalCommand",
    issuedAt: Date.now(),
    payload: {
      text: "Finish objective",
      initialInputText: "Finish objective\n\n<composer-context>selection</composer-context>",
      attachments: [f.attachment],
    },
  });

test(
  "real SDK Goal verifies, continues hidden, completes once and replays continuation origin",
  { timeout: 30000 },
  async () => {
    const f = await hostedGoalFixture();
    let checks = 0;
    f.pi.goalVerify = async () =>
      JSON.stringify(
        ++checks === 1
          ? { passed: false, reason: "missing evidence", nextAction: "Check actual artifact" }
          : { passed: true, reason: "artifact inspected", nextAction: "" },
      );
    try {
      assert.equal((await submit(f)).status, "accepted");
      const completed = goalWhen(f, (g) => g?.status === "verified");
      f.release.resolve();
      await completed;
      const goal = await f.hosted.goal.read();
      assert.equal(goal?.status, "complete");
      assert.equal(checks, 2);
      const snapshot = f.hosted.projector.getSnapshot();
      assert.equal(snapshot.goal?.verifications.length, 2);
      assert.equal(snapshot.rows.window.filter((r) => r.kind === "userInput").length, 1);
      assert.equal(
        snapshot.rows.window.filter(
          (r) => r.kind === "turnHeader" && r.origin === "goalContinuation",
        ).length,
        1,
      );
      const content = await readFile(f.hosted.sessionFile, "utf8");
      const entries = content
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      assert.equal(
        entries.filter((e) => e.type === "message" && e.message.role === "user").length,
        1,
      );
      const hidden = entries.filter(
        (e) => e.type === "custom_message" && e.customType === "goal-continuation",
      );
      assert.equal(hidden.length, 1);
      assert.equal(hidden[0].display, false);
      assert.equal(hidden[0].content.includes("requirements.md"), false);
      const projector = new PiToV4Projector("replay", "epoch");
      projector.replay(readPiJsonl(content).events);
      assert.equal(
        projector
          .getSnapshot()
          .rows.window.filter((r) => r.kind === "turnHeader" && r.origin === "goalContinuation")
          .length,
        1,
      );
      assert.equal(
        (await f.store.listSessionInputs!({ sessionID: goal!.sessionID })).filter(
          (e) => e.status === "promoted",
        ).length,
        1,
      );
      const resumed = await f.gateway.handleCommand({
        commandId: "goal-plan-after-complete",
        clientId: "desktop",
        sessionId: f.hosted.sessionId,
        ...(await f.cas()),
        type: "setPluginSessionMode",
        payload: { mode: { pluginId: "test-mode", modeId: "design" } },
        issuedAt: Date.now(),
      });
      assert.equal(resumed.status, "accepted", JSON.stringify(resumed));
    } finally {
      await f.close();
    }
  },
);

test(
  "same target pause/resume rejects verifier that ignores abort and returns late pass",
  { timeout: 30000 },
  async () => {
    const f = await hostedGoalFixture();
    const first = Promise.withResolvers<string>();
    const second = Promise.withResolvers<string>();
    let checks = 0;
    f.pi.goalVerify = () => (++checks === 1 ? first.promise : second.promise);
    try {
      assert.equal((await submit(f)).status, "accepted");
      const verifying = goalWhen(f, (g) => g?.status === "verifying");
      f.release.resolve();
      await verifying;
      const id = (await f.hosted.goal.read())!.targetID;
      await f.hosted.goal.pause();
      assert.equal((await f.hosted.goal.read())?.status, "paused");
      const again = goalWhen(f, (g) => g?.status === "verifying");
      await f.hosted.goal.resume();
      await again;
      first.resolve('{"passed":true,"reason":"stale","nextAction":""}');
      await first.promise;
      await Promise.resolve();
      await Promise.resolve();
      assert.equal((await f.hosted.goal.read())?.targetID, id);
      assert.equal((await f.hosted.goal.read())?.status, "active");
      assert.equal(
        f.hosted.projector.getSnapshot().goal?.verifications.some((v) => v.reason === "stale"),
        false,
      );
      const completed = goalWhen(f, (g) => g?.status === "verified");
      second.resolve('{"passed":true,"reason":"current","nextAction":""}');
      await completed;
      assert.equal(checks, 2);
    } finally {
      first.resolve("{}");
      second.resolve("{}");
      await f.close();
    }
  },
);

for (const result of ["empty", "exception", "no-action"] as const)
  test(
    `Goal verifier ${result} pauses without automatic continuation`,
    { timeout: 30000 },
    async () => {
      const f = await hostedGoalFixture();
      let checks = 0;
      f.pi.goalVerify = async () => {
        checks++;
        if (result === "exception") throw new Error("verifier unavailable");
        return result === "empty"
          ? ""
          : '{"passed":false,"reason":"needs manual help","nextAction":""}';
      };
      try {
        assert.equal((await submit(f)).status, "accepted");
        const paused = goalWhen(f, (g) => g?.status === "paused");
        f.release.resolve();
        await paused;
        assert.equal(checks, 1);
        assert.equal(f.prompts.length, 1);
        const entries = (await readFile(f.hosted.sessionFile, "utf8"))
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line));
        assert.equal(
          entries.filter((e) => e.type === "custom_message" && e.customType === "goal-continuation")
            .length,
          0,
        );
      } finally {
        await f.close();
      }
    },
  );

test(
  "busy typed Goal automatically drains with original identity",
  { timeout: 30000 },
  async () => {
    const f = await hostedGoalFixture();
    f.pi.goalVerify = async () => '{"passed":true,"reason":"done","nextAction":""}';
    try {
      const ack = await f.gateway.handleCommand({
        commandId: "ordinary-first",
        clientId: "desktop",
        sessionId: f.hosted.sessionId,
        type: "sendText",
        payload: { text: "ordinary task" },
        issuedAt: Date.now(),
      });
      assert.equal(ack.status, "accepted");
      await f.entered.promise;
      assert.equal((await submit(f, "auto-goal")).status, "accepted");
      assert.equal(f.hosted.queue.snapshot().items[0]?.kind, "sendGoalCommand");
      const completed = goalWhen(f, (g) => g?.status === "verified");
      f.release.resolve();
      await completed;
      assert.equal(f.hosted.queue.snapshot().items.length, 0);
      assert.equal(f.prompts.length, 2);
      const entries = (await readFile(f.hosted.sessionFile, "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      const users = entries.filter((e) => e.type === "message" && e.message.role === "user");
      assert.equal(users.length, 2);
      assert.equal(users[1].message.picodeInput.sourceCommandId, "auto-goal");
    } finally {
      await f.close();
    }
  },
);
