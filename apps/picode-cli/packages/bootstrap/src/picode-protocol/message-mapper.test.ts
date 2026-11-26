import assert from "node:assert/strict";
import test from "node:test";
import { zcodeMessageWithPartsSchema } from "@picode/shared";
import type { MessageWithParts } from "@picode/contracts";
import { mapMessageWithParts } from "./message-mapper.js";

test("mapMessageWithParts skips legacy goal_verification timeline parts while keeping supported ones", () => {
  const legacyMessage = {
    info: {
      id: "msg-1",
      sessionID: "sess-1",
      parentID: "msg-0",
      role: "assistant",
      agent: "build",
      time: { created: 1000, completed: 2000 },
      path: { cwd: "/workspace", root: "/workspace" },
      cost: 0,
      tokens: { input: 10, output: 20, reasoning: 0, cache: { read: 0, write: 0 } },
    },
    parts: [
      {
        id: "part-legacy-goal",
        sessionID: "sess-1",
        messageID: "msg-1",
        type: "timeline",
        timelineType: "goal_verification",
        status: "completed",
        display: "separator",
        time: { start: 1500, end: 1600 },
      },
      {
        id: "part-compact",
        sessionID: "sess-1",
        messageID: "msg-1",
        type: "timeline",
        timelineType: "context_compaction",
        status: "completed",
        display: "separator",
        time: { start: 1700, end: 1800 },
      },
      {
        id: "part-text",
        sessionID: "sess-1",
        messageID: "msg-1",
        type: "text",
        text: "Final answer",
      },
    ],
  } as unknown as MessageWithParts;

  const mapped = mapMessageWithParts(legacyMessage);
  const parsed = zcodeMessageWithPartsSchema.parse(mapped);
  assert.equal(parsed.parts.length, 2);
  assert.deepEqual(
    parsed.parts.map((part) => (part.type === "timeline" ? part.timelineType : part.type)),
    ["context_compaction", "text"],
  );
});
