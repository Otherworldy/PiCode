import assert from "node:assert/strict";
import test from "node:test";
import { hostedGoalFixture } from "./hosted-goal.fixture.js";

for (const scenario of [
  {
    name: "mode objective only",
    payload: { text: "  Canonical Goal  " },
    expected: "Canonical Goal",
  },
  {
    name: "legacy slash",
    payload: { text: "Canonical Goal", displayText: "  /GoAl replace Canonical Goal  " },
    expected: "/GoAl replace Canonical Goal",
  },
] as const) {
  test(
    `real Pi SDK admits identical durable/executed first input for ${scenario.name}`,
    { timeout: 30_000 },
    async () => {
      const f = await hostedGoalFixture();
      try {
        const ack = await f.gateway.handleCommand({
          type: "sendGoalCommand",
          commandId: "canonical-goal-first",
          clientId: "desktop",
          sessionId: f.hosted.sessionId,
          issuedAt: Date.now(),
          payload: scenario.payload,
        });
        assert.equal(ack.status, "accepted", JSON.stringify(ack));
        await f.entered.promise;
        assert.equal((await f.hosted.goal.read())?.objective, "Canonical Goal");
        const input = await f.store.getSessionInputById!("queue_canonical-goal-first");
        assert.equal(input?.payload.conversationInputIntent?.text, "Canonical Goal");
        assert.equal(input?.payload.conversationInputIntent?.initialInputText, scenario.expected);
        assert.equal(f.prompts.length, 1);
        assert.ok(f.prompts[0]?.includes(scenario.expected));
      } finally {
        await f.close();
      }
    },
  );
}
