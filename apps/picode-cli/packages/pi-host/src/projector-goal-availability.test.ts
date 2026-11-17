import assert from "node:assert/strict";
import test from "node:test";
import {
  applyConversationDeltas,
  type ConversationSnapshot,
} from "@picode/shared/picode-protocol-v4";
import { PiToV4Projector } from "./projector.js";
import type { PiHostEvent } from "./types.js";

function goal(
  status: NonNullable<ConversationSnapshot["goal"]>["status"],
): NonNullable<ConversationSnapshot["goal"]> {
  return {
    targetId: "goal-1",
    objective: "Complete the acceptance task",
    summaryTitle: null,
    timeUsedSeconds: 0,
    activeRunStartedAtMs: null,
    status,
    iteration: 1,
    verifications: [],
    iterations: [],
  };
}

for (const profile of ["continuous", "replayable"] as const) {
  for (const status of ["active", "verifying", "paused", "verified", null] as const) {
    test(`${profile}: turn lifecycle preserves ${status ?? "absent"} Goal controls in snapshots and deltas`, () => {
      const projector = new PiToV4Projector("s1", "e1", { profile });
      projector.replaceGoal(status ? goal(status) : null, status === "verifying");
      const assertControls = (snapshot: ConversationSnapshot) => {
        assert.equal(
          snapshot.availability.pauseGoal.allowed,
          status === "active" || status === "verifying",
        );
        assert.equal(snapshot.availability.resumeGoal.allowed, status === "paused");
      };
      assertControls(projector.getSnapshot());
      for (const event of [
        { type: "agent_start" },
        { type: "agent_end" },
        { type: "agent_settled" },
      ] satisfies PiHostEvent[]) {
        const before = structuredClone(projector.getSnapshot());
        const deltas = projector.apply(event);
        assertControls(applyConversationDeltas(before, deltas));
        assertControls(projector.getSnapshot());
      }
    });
  }

  for (const status of ["active", "paused"] as const) {
    test(`${profile}: standalone agent_settled preserves ${status} Goal controls`, () => {
      const projector = new PiToV4Projector("s1", "e1", { profile });
      projector.replaceGoal(goal("active"), false);
      projector.apply({ type: "agent_start" });
      if (status === "paused") projector.replaceGoal(goal(status), false);
      const before = structuredClone(projector.getSnapshot());
      assert.equal(before.control.phase, "running");
      const deltas = projector.apply({ type: "agent_settled" });
      const restored = applyConversationDeltas(before, deltas);
      assert.equal(restored.control.phase, "completedSuccess");
      assert.equal(restored.availability.pauseGoal.allowed, status === "active");
      assert.equal(restored.availability.resumeGoal.allowed, status === "paused");
      assert.deepEqual(restored.availability, projector.getSnapshot().availability);
    });

    test(`${profile}: reload and replay preserve current ${status} Goal controls`, () => {
      const events: PiHostEvent[] = [{ type: "agent_start" }, { type: "agent_end" }];
      for (const method of ["reload", "replay"] as const) {
        const projector = new PiToV4Projector("s1", "e1", { profile });
        for (const event of events) projector.apply(event);
        projector.replaceGoal(goal(status), false);
        const before = structuredClone(projector.getSnapshot());
        const deltas = projector[method](events);
        const restored = applyConversationDeltas(before, deltas);
        assert.deepEqual(restored.goal, before.goal);
        assert.equal(restored.availability.pauseGoal.allowed, status === "active");
        assert.equal(restored.availability.resumeGoal.allowed, status === "paused");
        assert.equal(restored.availability.fork.allowed, true);
        assert.equal(restored.availability.compact.allowed, true);
        assert.deepEqual(restored.availability, projector.getSnapshot().availability);
      }
    });
  }

  test(`${profile}: pausing before agent settles keeps explicit resume available`, () => {
    const projector = new PiToV4Projector("s1", "e1", { profile });
    projector.replaceGoal(goal("active"), false);
    projector.apply({ type: "agent_start" });
    projector.replaceGoal(goal("paused"), false);
    const before = structuredClone(projector.getSnapshot());
    const deltas = projector.apply({ type: "agent_end" });
    const restored = applyConversationDeltas(before, deltas);
    assert.equal(restored.availability.pauseGoal.allowed, false);
    assert.equal(restored.availability.resumeGoal.allowed, true);
    assert.deepEqual(restored.availability, projector.getSnapshot().availability);
  });
}
