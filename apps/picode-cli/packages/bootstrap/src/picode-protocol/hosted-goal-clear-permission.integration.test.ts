import assert from "node:assert/strict";
import { mkdir, readFile, rename, rm } from "node:fs/promises";
import test from "node:test";
import type { CommandPayloadMap } from "@picode/shared/picode-protocol-v4";
import { hostedGoalFixture } from "./hosted-goal.fixture.js";

type Fixture = Awaited<ReturnType<typeof hostedGoalFixture>>;
let seq = 0;
async function command<T extends keyof CommandPayloadMap>(
  f: Fixture,
  type: T,
  payload: CommandPayloadMap[T],
) {
  return f.gateway.handleCommand({
    commandId: `clear-permission-${++seq}`,
    clientId: "permission-test",
    sessionId: f.hosted.sessionId,
    type,
    payload,
    ...(await f.cas()),
    issuedAt: Date.now(),
  });
}
function waitForPermission(f: Fixture) {
  return new Promise<void>((resolve, reject) => {
    const check = () => {
      if (!f.hosted.ui.snapshot().pending.some((p) => p.kind === "permission")) return;
      clearTimeout(timer);
      off();
      resolve();
    };
    const timer = setTimeout(() => {
      off();
      reject(new Error("permission not requested"));
    }, 5000);
    const off = f.hosted.onDeltas(check);
    check();
  });
}
async function closeFixture(f: Fixture, closing?: Promise<unknown>) {
  for (const pending of f.hosted.ui.snapshot().pending)
    f.hosted.ui.respond({ id: pending.interactionId, cancelled: true });
  await closing?.catch(() => undefined);
  await f.close();
}
async function requireClose(pending: Promise<unknown>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      pending,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("Goal close is blocked by unanswered authorization")),
          3000,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

test(
  "clear completes while Goal waits for unanswered SDK tool authorization",
  { timeout: 15000 },
  async () => {
    const f = await hostedGoalFixture({ requestToolApproval: true });
    let closing: Promise<unknown> | undefined;
    try {
      const waiting = waitForPermission(f);
      assert.equal(
        (await command(f, "sendGoalCommand", { text: "Read the requirements" })).status,
        "accepted",
      );
      await waiting;
      const targetId = f.hosted.projector.getSnapshot().goal?.targetId;
      assert.ok(targetId);
      const pendingIds = f.hosted.ui.snapshot().pending.map((p) => p.interactionId);
      const result = command(f, "clearGoal", {
        expectedTargetId: targetId,
        expectedQueuedGoalItemIds: [],
      });
      closing = result;
      await requireClose(result);
      const closed = await result;
      assert.equal(closed.status, "accepted", JSON.stringify(closed));
      assert.equal(f.pi.isStreaming, false);
      assert.equal(await f.hosted.goal.read(), null);
      assert.deepEqual(f.hosted.ui.snapshot().pending, []);
      assert.deepEqual(f.hosted.projector.getSnapshot().pendingInteractions, []);
      assert.ok(pendingIds.length > 0);
    } finally {
      await closeFixture(f, closing);
    }
  },
);

test(
  "paused Goal clear persists no-Goal context without cancelling ordinary authorization",
  { timeout: 15000 },
  async () => {
    const f = await hostedGoalFixture({ requestToolApproval: true });
    let closing: Promise<unknown> | undefined;
    try {
      let waiting = waitForPermission(f);
      assert.equal(
        (await command(f, "sendGoalCommand", { text: "first Goal read" })).status,
        "accepted",
      );
      await waiting;
      const pause = command(f, "pauseGoal", {});
      closing = pause;
      await requireClose(pause);
      assert.equal((await pause).status, "accepted");
      assert.equal((await f.hosted.goal.read())?.status, "paused");
      const targetId = f.hosted.projector.getSnapshot().goal?.targetId;
      assert.ok(targetId);
      waiting = waitForPermission(f);
      assert.equal(
        (await command(f, "sendText", { text: "ordinary read after pause" })).status,
        "accepted",
      );
      await waiting;
      const pendingIds = f.hosted.ui.snapshot().pending.map((p) => p.interactionId);
      const close = command(f, "clearGoal", {
        expectedTargetId: targetId,
        expectedQueuedGoalItemIds: [],
      });
      closing = close;
      await requireClose(close);
      assert.equal((await close).status, "accepted");
      assert.equal(f.pi.isStreaming, true);
      assert.deepEqual(
        f.hosted.ui.snapshot().pending.map((p) => p.interactionId),
        pendingIds,
      );
      assert.equal(await f.hosted.goal.read(), null);
      const entries = (await readFile(f.hosted.sessionFile, "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      const hidden = entries
        .filter((entry) => entry.type === "custom" && entry.customType === "goal-state")
        .at(-1);
      assert.match(hidden?.data.content ?? "", /No active session goal/);
    } finally {
      await closeFixture(f, closing);
    }
  },
);

test(
  "queue-only clear preserves an unrelated ordinary tool authorization",
  { timeout: 15000 },
  async () => {
    const f = await hostedGoalFixture({ requestToolApproval: true });
    try {
      const waiting = waitForPermission(f);
      assert.equal((await command(f, "sendText", { text: "ordinary read" })).status, "accepted");
      await waiting;
      const pendingIds = f.hosted.ui.snapshot().pending.map((p) => p.interactionId);
      assert.equal(
        (await command(f, "sendGoalCommand", { text: "later Goal" })).status,
        "accepted",
      );
      const ids = f.hosted.queue
        .snapshot()
        .items.filter((i) => i.kind === "sendGoalCommand")
        .map((i) => i.queueItemId);
      const closed = await command(f, "clearGoal", {
        expectedTargetId: null,
        expectedQueuedGoalItemIds: ids,
      });
      assert.equal(closed.status, "accepted", JSON.stringify(closed));
      assert.equal(f.pi.isStreaming, true);
      assert.deepEqual(
        f.hosted.ui.snapshot().pending.map((p) => p.interactionId),
        pendingIds,
      );
    } finally {
      await closeFixture(f);
    }
  },
);

test(
  "busy clear reports a real JSONL write failure and retries without cancelling ordinary authorization",
  { timeout: 20_000 },
  async () => {
    const f = await hostedGoalFixture({ requestToolApproval: true });
    const file = f.hosted.sessionFile;
    const backup = file + ".backup";
    let closing: Promise<unknown> | undefined;
    try {
      let waiting = waitForPermission(f);
      assert.equal(
        (await command(f, "sendGoalCommand", { text: "Goal read before failure" })).status,
        "accepted",
      );
      await waiting;
      assert.equal((await command(f, "pauseGoal", {})).status, "accepted");
      const targetId = f.hosted.projector.getSnapshot().goal!.targetId;
      waiting = waitForPermission(f);
      assert.equal(
        (await command(f, "sendText", { text: "ordinary authorization during failure" })).status,
        "accepted",
      );
      await waiting;
      const ids = f.hosted.ui.snapshot().pending.map((p) => p.interactionId);
      await rename(file, backup);
      await mkdir(file);
      try {
        const close = command(f, "clearGoal", {
          expectedTargetId: targetId,
          expectedQueuedGoalItemIds: [],
        });
        closing = close;
        await requireClose(close);
        assert.notEqual((await close).status, "accepted");
        assert.equal((await f.hosted.goal.read())?.targetID, targetId);
        assert.equal(f.hosted.projector.getSnapshot().goal?.targetId, targetId);
      } finally {
        await rm(file, { recursive: true });
        await rename(backup, file);
      }
      assert.equal(f.pi.isStreaming, true);
      assert.deepEqual(
        f.hosted.ui.snapshot().pending.map((p) => p.interactionId),
        ids,
      );
      const close = command(f, "clearGoal", {
        expectedTargetId: targetId,
        expectedQueuedGoalItemIds: [],
      });
      closing = close;
      await requireClose(close);
      assert.equal((await close).status, "accepted");
      assert.equal(await f.hosted.goal.read(), null);
      assert.equal(f.pi.isStreaming, true);
      assert.deepEqual(
        f.hosted.ui.snapshot().pending.map((p) => p.interactionId),
        ids,
      );
      const entries = (await readFile(file, "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      assert.match(
        entries.filter((e) => e.type === "custom" && e.customType === "goal-state").at(-1)?.data
          .content ?? "",
        /No active session goal/,
      );
    } finally {
      await closeFixture(f, closing);
    }
  },
);
