import assert from "node:assert/strict";
import test from "node:test";
import { resolveZCodeVisibleSessionTitle } from "@picode/shared";
import type { ConversationSnapshot } from "@picode/shared/picode-protocol-v4";
import { SessionsIndexProjection } from "./sessions-index-projection.js";

function titled(title: string, titleSource: "generated" | "custom" = "generated") {
  return {
    sessionId: "s1",
    meta: { title, titleSource },
    control: { phase: "completedSuccess", sessionEnded: true },
    rows: { window: [] },
    backgroundWorks: [],
    pendingInteractions: [],
  } as unknown as ConversationSnapshot;
}

const extra = { createdAt: 1, lastActivityAt: 2 };

test("live summary keeps a worktree directory", () => {
  const projection = new SessionsIndexProjection("D:/repo", "epoch");
  const deltas = projection.upsertFromConversation(
    {
      sessionId: "s1",
      meta: { title: "todo", titleSource: "generated" },
      control: { phase: "running", sessionEnded: false },
      rows: { window: [] },
      backgroundWorks: [],
      pendingInteractions: [],
    } as unknown as ConversationSnapshot,
    {
      createdAt: 1,
      lastActivityAt: 2,
      workingDirectory: "D:/repo/.worktrees/todo-1",
    },
  );
  assert.equal(deltas[0]?.op, "session.upserted");
  if (deltas[0]?.op !== "session.upserted") return;
  assert.equal(deltas[0].session.workingDirectory, "D:/repo/.worktrees/todo-1");
});

test("a slash command does not replace or stick as the session title", () => {
  const kept = new SessionsIndexProjection("ws", "epoch");
  kept.upsertFromConversation(titled("修登录"), extra);
  assert.equal(kept.upsertFromConversation(titled("/plannotator-plan-mode"), extra).length, 0);
  assert.equal(kept.getSnapshot().sessions[0]?.title, "修登录");

  const replaced = new SessionsIndexProjection("ws", "epoch");
  replaced.upsertFromConversation(titled("/plannotator-plan-mode"), extra);
  const fixed = replaced.upsertFromConversation(titled("修登录"), extra);
  assert.equal(fixed[0]?.op, "session.upserted");
  if (fixed[0]?.op !== "session.upserted") return;
  assert.equal(fixed[0].session.title, "修登录");
});

test("a finished ask does not keep the waiting badge", () => {
  const projection = new SessionsIndexProjection("ws", "epoch");
  const deltas = projection.upsertFromConversation(
    {
      sessionId: "s1",
      meta: { title: "问", titleSource: "generated" },
      control: { phase: "running", sessionEnded: false },
      rows: {
        window: [
          {
            kind: "toolCall",
            rowId: 1,
            toolCallId: "c1",
            toolName: "AskUserQuestion",
            status: "success",
            endedAt: 2,
            inputText: "",
          },
        ],
      },
      backgroundWorks: [],
      pendingInteractions: [
        {
          interactionId: "q1",
          kind: "userInput",
          anchorRowId: null,
          createdAt: 1,
          payload: {
            kind: "userInput",
            prompt: "哪一种？",
            freeText: false,
            toolCallId: "c1",
            questions: [
              {
                question: "哪一种？",
                header: "Ask",
                options: [{ value: "A", label: "A" }],
              },
            ],
          },
        },
      ],
    } as unknown as ConversationSnapshot,
    extra,
  );
  assert.equal(deltas[0]?.op, "session.upserted");
  if (deltas[0]?.op !== "session.upserted") return;
  assert.equal(deltas[0].session.pendingInteraction, undefined);
  assert.equal(deltas[0].session.pendingInteractionSummary, undefined);
});

for (const toolCallId of ["new-call", "c1"]) {
  test(`an older finished ask does not hide a new request with call ID ${toolCallId}`, () => {
    const snapshot = {
      sessionId: "s1",
      meta: { title: "问", titleSource: "generated" },
      control: { phase: "running", sessionEnded: false },
      rows: {
        window: [
          {
            kind: "toolCall",
            rowId: 1,
            toolCallId: "c1",
            toolName: "AskUserQuestion",
            status: "success",
            endedAt: 1,
            inputText: "",
          },
        ],
      },
      backgroundWorks: [],
      pendingInteractions: [
        {
          interactionId: "q1",
          kind: "userInput",
          anchorRowId: null,
          createdAt: 2,
          payload: {
            kind: "userInput",
            prompt: "哪一种？",
            freeText: false,
            toolCallId,
            toolName: "AskUserQuestion",
            questions: [
              {
                question: "哪一种？",
                header: "Ask",
                options: [{ value: "A", label: "A" }],
              },
            ],
          },
        },
      ],
    } as unknown as ConversationSnapshot;
    const projection = new SessionsIndexProjection("ws", "epoch");
    const deltas = projection.upsertFromConversation(snapshot, extra);
    assert.equal(deltas[0]?.op, "session.upserted");
    if (deltas[0]?.op !== "session.upserted") return;
    assert.equal(deltas[0].session.pendingInteraction?.interactionId, "q1");
    assert.equal(deltas[0].session.pendingInteractionSummary?.userInputCount, 1);
  });
}

test("a running ask still shows the waiting badge", () => {
  const projection = new SessionsIndexProjection("ws", "epoch");
  const deltas = projection.upsertFromConversation(
    {
      sessionId: "s1",
      meta: { title: "问", titleSource: "generated" },
      control: { phase: "running", sessionEnded: false },
      rows: {
        window: [
          {
            kind: "toolCall",
            rowId: 1,
            toolCallId: "c1",
            toolName: "AskUserQuestion",
            status: "running",
            inputText: "",
          },
        ],
      },
      backgroundWorks: [],
      pendingInteractions: [
        {
          interactionId: "q1",
          kind: "userInput",
          anchorRowId: null,
          createdAt: 1,
          payload: {
            kind: "userInput",
            prompt: "哪一种？",
            freeText: false,
            toolName: "AskUserQuestion",
            questions: [
              {
                question: "哪一种？",
                header: "Ask",
                options: [{ value: "A", label: "A" }],
              },
            ],
          },
        },
      ],
    } as unknown as ConversationSnapshot,
    extra,
  );
  assert.equal(deltas[0]?.op, "session.upserted");
  if (deltas[0]?.op !== "session.upserted") return;
  assert.equal(deltas[0].session.pendingInteraction?.interactionId, "q1");
  assert.equal(deltas[0].session.pendingInteractionSummary?.userInputCount, 1);
});

test("a later select still shows after an earlier ask finished", () => {
  const projection = new SessionsIndexProjection("ws", "epoch");
  const deltas = projection.upsertFromConversation(
    {
      sessionId: "s1",
      meta: { title: "问", titleSource: "generated" },
      control: { phase: "running", sessionEnded: false },
      rows: {
        window: [
          {
            kind: "toolCall",
            rowId: 1,
            toolCallId: "c1",
            toolName: "AskUserQuestion",
            status: "success",
            inputText: "",
          },
        ],
      },
      backgroundWorks: [],
      pendingInteractions: [
        {
          interactionId: "select-1",
          kind: "userInput",
          anchorRowId: null,
          createdAt: 2,
          payload: {
            kind: "userInput",
            prompt: "选一个",
            freeText: false,
            options: [{ optionId: "1. A", label: "1. A" }],
            questions: [
              {
                question: "选一个",
                header: "Ask",
                options: [{ value: "1. A", label: "1. A" }],
              },
            ],
          },
        },
      ],
    } as unknown as ConversationSnapshot,
    extra,
  );
  assert.equal(deltas[0]?.op, "session.upserted");
  if (deltas[0]?.op !== "session.upserted") return;
  assert.equal(deltas[0].session.pendingInteraction?.interactionId, "select-1");
});

test("stored slash-command title falls through to the next real user message", () => {
  const title = resolveZCodeVisibleSessionTitle({
    title: "/plannotator-plan-mode",
    messages: [
      {
        info: { role: "user", id: "u0", time: { created: 1, updated: 1 } },
        parts: [{ type: "text", text: "/plannotator-plan-mode" }],
      },
      {
        info: { role: "user", id: "u1", time: { created: 2, updated: 2 } },
        parts: [{ type: "text", text: "修登录" }],
      },
    ] as never,
  });
  assert.equal(title, "修登录");
});

function summaryOf(snapshot: Partial<ConversationSnapshot> & Record<string, unknown>) {
  const projection = new SessionsIndexProjection("ws", "epoch");
  const deltas = projection.upsertFromConversation(
    {
      sessionId: "s1",
      meta: { title: "干活", titleSource: "generated" },
      control: { phase: "completedSuccess", sessionEnded: true, activeWorks: [] },
      rows: { window: [] },
      backgroundWorks: [],
      pendingInteractions: [],
      ...snapshot,
    } as unknown as ConversationSnapshot,
    extra,
  );
  const [first] = deltas;
  return first?.op === "session.upserted" ? first.session : undefined;
}

// 空闲时手动 compact 不新开一轮，control.phase 还是终态；列表要照常转圈。
test("an idle compact is reported as running to the sidebar", () => {
  assert.equal(
    summaryOf({
      control: {
        phase: "completedSuccess",
        sessionEnded: true,
        activeWorks: [{ kind: "compact", startedAt: 1 }],
      },
    })?.phase,
    "running",
  );
});

test("a live subagent keeps the parent session running in the sidebar", () => {
  assert.equal(
    summaryOf({
      backgroundWorks: [
        {
          workId: "child-1",
          kind: "subagent",
          title: "调研",
          status: "running",
          startedAt: 1,
          anchorRowId: null,
        },
      ],
    })?.phase,
    "running",
  );
});

test("a background bash does not turn the sidebar spinner on", () => {
  assert.equal(
    summaryOf({
      backgroundWorks: [
        {
          workId: "bash-1",
          kind: "bash",
          title: "pnpm dev",
          status: "running",
          startedAt: 1,
          anchorRowId: null,
        },
      ],
    })?.phase,
    "completedSuccess",
  );
});
