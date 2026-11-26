import assert from "node:assert/strict";
import test from "node:test";
import {
  goalStateSchema,
  parseCommandEnvelope,
  type CommandAck,
  type ConversationSnapshot,
} from "@picode/shared/picode-protocol-v4";
import { buildComposerGoalInput, parseComposerPromptContexts } from "./composerPromptContexts.js";
import {
  dispatchGoalSubmission,
  exitGoalMode,
  goalModeSelected,
  goalModeSwitchBlocked,
  hasUnfinishedGoalMode,
  selectGoalAfterModeExit,
} from "./goalModeSubmission.js";
import { encodePluginModeSwitch } from "./pluginSessionMode.js";
import { pendingCommandReplayFor } from "../pendingCommandReplay.js";

const accepted: CommandAck = {
  commandId: "original-command",
  status: "accepted",
  revisionAtDecision: 1,
};

test("Composer input → SessionPane Goal dispatch preserves every first-input context and ready attachment", async () => {
  const input = buildComposerGoalInput("  deliver feature  \n", {
    codeComments: [
      {
        id: "code",
        workspacePath: "/workspace",
        sourceTitle: "source.ts",
        selectedText: "const x = 1",
        comment: "fix this",
        startLine: 1,
        endLine: 1,
      },
    ],
    conversationSelections: [{ text: "selected conversation" }],
    webElements: [
      {
        id: "web",
        workspacePath: "/workspace",
        pageUrl: "https://example.test",
        pageTitle: "Page",
        tagName: "button",
        text: "Save",
        capturedAt: 1,
      },
    ],
    pptxElements: [
      {
        id: "slide",
        workspacePath: "/workspace",
        sourcePath: "slides.pptx",
        sourceTitle: "Slides",
        sourceFingerprint: `sha256:${"a".repeat(64)}`,
        slideIndex: 0,
        slidePart: "ppt/slides/slide1.xml",
        nodeId: "shape1",
        nodeName: "Title",
        nodeType: "shape",
        bounds: { x: 0, y: 0, width: 1, height: 1 },
        zIndex: 0,
        capturedAt: 1,
        comment: "Update title",
      },
    ],
    pluginUiContexts: [
      {
        id: "plugin",
        sessionId: "prewarm-session",
        pluginId: "test-plugin",
        toolCallId: "tool-1",
        text: "plugin model context",
      },
    ],
  });
  assert.equal(input.goalObjective, "deliver feature");
  assert.equal(input.contextAttachmentCount, 5);
  assert.notEqual(input.initialInputText, input.goalObjective);
  const parsed = parseComposerPromptContexts(input.initialInputText, {
    workspacePath: "/workspace",
  });
  assert.equal(parsed.visibleContent, input.goalObjective);
  assert.equal(parsed.codeComments.length, 1);
  assert.equal(parsed.conversationSelections.length, 1);
  assert.equal(parsed.webElements.length, 1);
  assert.equal(parsed.pptxElements.length, 1);
  assert.equal(parsed.pluginUiContexts.length, 1);
  const attachment = {
    ref: "artifact://ready",
    fileName: "photo.png",
    mime: "image/png",
    bytes: 12,
  };
  const contexts = [{ kind: "shared_context_import" as const, context_id: "shared-1" }];
  let calls = 0;
  await dispatchGoalSubmission(
    async (type, payload, sessionId) => {
      calls++;
      assert.equal(type, "sendGoalCommand");
      assert.equal(sessionId, "prewarm-session");
      assert.equal(payload.text, "deliver feature");
      assert.equal(payload.initialInputText, input.initialInputText);
      assert.deepEqual(payload.attachments, [attachment]);
      assert.deepEqual(payload.context_refs, contexts);
      assert.equal(payload.mode, "yolo");
      assert.deepEqual(payload.modelSelection, {
        providerId: "test",
        modelId: "model",
        options: { reasoningLevel: "high" },
      });
      assert.deepEqual(payload.expectedHeldQueueItemIds, ["held-1"]);
      const command = parseCommandEnvelope({
        commandId: accepted.commandId,
        clientId: "desktop",
        sessionId,
        type,
        payload,
        issuedAt: 1,
      });
      assert.equal(command.ok, true);
      if (!command.ok) throw new Error("invalid Goal command");
      const replay = pendingCommandReplayFor(command.envelope);
      assert.equal(command.envelope.commandId, "original-command");
      assert.equal(replay?.kind, "input");
      if (replay?.kind !== "input") throw new Error("expected input replay");
      assert.deepEqual(replay.payload, payload);
      return accepted;
    },
    "prewarm-session",
    input.goalObjective,
    input.initialInputText,
    {
      attachments: [attachment],
      context_refs: contexts,
      mode: "yolo",
      modelSelection: { providerId: "test", modelId: "model", options: { reasoningLevel: "high" } },
      planEnabled: false,
      heldQueueDisposition: "keepQueueAndSend",
      expectedHeldQueueItemIds: ["held-1"],
    },
  );
  assert.equal(calls, 1);
});

for (const failure of ["transport", "failed", "rejected"] as const) {
  test(`prewarmed Goal ${failure} preserves the pending identity and never dispatches a replacement`, async () => {
    const commands: string[] = [];
    let promoted = false;
    await assert.rejects(async () => {
      await dispatchGoalSubmission(
        async () => {
          commands.push("original-command");
          if (failure === "transport") throw new Error("connection lost after admission");
          return { ...accepted, status: failure, reasonCode: "unconfirmed" };
        },
        "prewarm-session",
        "objective",
        "objective\ncontext",
        {},
      );
      promoted = true;
    });
    assert.deepEqual(commands, ["original-command"]);
    assert.equal(promoted, false);
  });
}

test("context-only input cannot start an empty Goal", async () => {
  await assert.rejects(
    dispatchGoalSubmission(
      async () => {
        assert.fail("must not dispatch");
      },
      "session",
      "  ",
      "hidden context",
      {},
    ),
    /objective/,
  );
});

for (const status of [
  "active",
  "verifying",
  "paused",
  "notSatisfied",
  "failed",
  "verified",
] as const) {
  test(`Host ${status} determines mode locks; only verified releases`, () => {
    const snapshot = {
      goal: goalStateSchema.parse({
        objective: "objective",
        status,
        iteration: 1,
        verifications: [],
      }),
      queue: { items: [] } as unknown as ConversationSnapshot["queue"],
    };
    assert.equal(hasUnfinishedGoalMode(snapshot), status !== "verified");
    assert.equal(goalModeSelected(snapshot, false), status !== "verified");
    const samplePluginModeSwitch = encodePluginModeSwitch({
      pluginId: "picode-ui-design@picode-local",
      modeId: "ui-design",
    });
    for (const mode of ["plan", samplePluginModeSwitch])
      assert.equal(goalModeSwitchBlocked(snapshot, mode), status !== "verified");
  });
}

test("queued Goal locks modes even before Goal projection and after a previous verified Goal", () => {
  const queue = {
    items: [{ kind: "sendGoalCommand" }],
  } as unknown as ConversationSnapshot["queue"];
  assert.equal(hasUnfinishedGoalMode({ goal: null, queue }), true);
  assert.equal(goalModeSwitchBlocked({ goal: null, queue }, "plan"), true);
  assert.equal(
    goalModeSwitchBlocked(
      { goal: null, queue },
      encodePluginModeSwitch({ pluginId: "picode-ui-design@picode-local", modeId: "ui-design" }),
    ),
    true,
  );
  const verified = goalStateSchema.parse({
    objective: "previous",
    status: "verified",
    iteration: 1,
    verifications: [],
  });
  assert.equal(goalModeSelected({ goal: verified, queue }, false), true);
  assert.equal(goalModeSwitchBlocked({ goal: verified, queue }, "plan"), true);
});

for (const failure of ["plugin-mode", "plan"] as const) {
  test(`${failure} exit failure prevents Goal selection and submission`, async () => {
    const events: string[] = [];
    await assert.rejects(
      selectGoalAfterModeExit({
        exitPluginMode: async () => {
          events.push("exit-plugin");
          if (failure === "plugin-mode") throw new Error("not accepted");
        },
        exitPlan: async () => {
          events.push("exit-plan");
          if (failure === "plan") throw new Error("not accepted");
        },
        selectGoal: () => {
          events.push("select-goal");
        },
      }),
    );
    assert.deepEqual(
      events,
      failure === "plugin-mode" ? ["exit-plugin"] : ["exit-plugin", "exit-plan"],
    );
  });
}

test("Goal selection waits for accepted mode exits", async () => {
  let release!: () => void;
  let selected = false;
  const pending = selectGoalAfterModeExit({
    exitPlan: () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    selectGoal: () => {
      selected = true;
    },
  });
  await Promise.resolve();
  assert.equal(selected, false);
  release();
  await pending;
  assert.equal(selected, true);
});

test("budget-limited Host Goal remains locked until verified", () => {
  // 旧端/新增状态仍遵循 verified-only 释放边界，不把枚举外状态当作完成。
  const snapshot = {
    goal: { status: "budgetlimited" },
    queue: { items: [] },
  } as unknown as ConversationSnapshot;
  assert.equal(hasUnfinishedGoalMode(snapshot), true);
  assert.equal(goalModeSwitchBlocked(snapshot, "plan"), true);
  assert.equal(
    goalModeSwitchBlocked(
      snapshot,
      encodePluginModeSwitch({ pluginId: "picode-ui-design@picode-local", modeId: "ui-design" }),
    ),
    true,
  );
});

function exitSnapshot(status: "paused" | "verifying" | null) {
  return {
    revision: 17,
    goal: status
      ? goalStateSchema.parse({
          targetId: "target-1",
          objective: "objective",
          status,
          iteration: 1,
          verifications: [],
        })
      : null,
    queue: {
      items: [
        { kind: "sendGoalCommand", queueItemId: "goal-1" },
        { kind: "sendText", queueItemId: "ordinary-1" },
        { kind: "sendGoalCommand", queueItemId: "goal-2" },
        { kind: "compact", queueItemId: "compact-1" },
      ],
    },
  } as unknown as ConversationSnapshot;
}

for (const status of ["paused", "verifying", null] as const) {
  for (const ackStatus of ["accepted", "duplicate"] as const) {
    test(`${status ?? "queued"} exit waits for clean ${ackStatus}, sends every typed Goal ID and preserves other draft fields`, async () => {
      const draft = { goalModeEnabled: true, text: "draft", attachments: ["ready-ref"] };
      const snapshot = exitSnapshot(status);
      let release!: (ack: CommandAck) => void;
      let calls = 0;
      const pending = exitGoalMode({
        snapshot,
        clearHostGoal: (payload, baseRevision) => {
          calls++;
          assert.deepEqual(payload, {
            expectedTargetId: status ? "target-1" : null,
            expectedQueuedGoalItemIds: ["goal-1", "goal-2"],
          });
          assert.equal(baseRevision, 17);
          return new Promise((resolve) => {
            release = resolve;
          });
        },
        isCurrentScope: () => true,
        clearDraftSelection: () => {
          draft.goalModeEnabled = false;
        },
      });
      assert.equal(draft.goalModeEnabled, true);
      assert.equal(snapshot.goal?.status ?? null, status);
      release({ ...accepted, status: ackStatus });
      await pending;
      assert.equal(calls, 1);
      assert.deepEqual(draft, {
        goalModeEnabled: false,
        text: "draft",
        attachments: ["ready-ref"],
      });
      assert.equal(snapshot.queue.items.length, 4, "UI never fabricates Host projection");
    });
  }
}

for (const ack of [
  null,
  { ...accepted, status: "failed" },
  { ...accepted, status: "rejected" },
  { ...accepted, status: "stale" },
  { ...accepted, status: "noop" },
  { ...accepted, status: "duplicate", reasonCode: "goal.targetMissing" },
  { ...accepted, reasonCode: "goal.targetMismatch" },
  { ...accepted, status: "duplicate", reasonCode: "" },
] as (CommandAck | null)[]) {
  test(`Goal exit ${ack?.status ?? "missing ACK"} / ${ack?.reasonCode ?? "no reason"} retains draft and attachments`, async () => {
    const draft = { goalModeEnabled: true, text: "draft", attachments: ["ready-ref"] };
    await assert.rejects(
      exitGoalMode({
        snapshot: exitSnapshot("paused"),
        clearHostGoal: async () => ack,
        isCurrentScope: () => true,
        clearDraftSelection: () => {
          draft.goalModeEnabled = false;
        },
      }),
    );
    assert.deepEqual(draft, { goalModeEnabled: true, text: "draft", attachments: ["ready-ref"] });
  });
}

for (const scopeChange of ["workspace", "session", "pane", "away-and-back", "unmount"]) {
  test(`Goal exit ignores delayed ACK after ${scopeChange}`, async () => {
    const binding = {
      workspaceKey: "remote:workspace-1",
      sessionId: "session-1",
      paneId: "pane-1",
      active: true,
    };
    let currentBinding = binding;
    let release!: (ack: CommandAck) => void;
    const pending = exitGoalMode({
      snapshot: exitSnapshot("paused"),
      clearHostGoal: () =>
        new Promise((resolve) => {
          release = resolve;
        }),
      isCurrentScope: () => binding.active && currentBinding === binding,
      clearDraftSelection: () => {
        assert.fail("must not mutate another scope");
      },
    });
    if (scopeChange === "unmount") binding.active = false;
    else {
      currentBinding = {
        ...binding,
        ...(scopeChange === "workspace" ? { workspaceKey: "remote:workspace-2" } : {}),
        ...(scopeChange === "session" ? { sessionId: "session-2" } : {}),
        ...(scopeChange === "pane" ? { paneId: "pane-2" } : {}),
      };
      // 切走再回来虽然标识相同，已经是新一代绑定，不能复用原回执。
      if (scopeChange === "away-and-back") assert.deepEqual(currentBinding, binding);
    }
    release(accepted);
    await assert.rejects(pending, /scope/);
  });
}

test("transport-unknown Goal exit preserves draft and does not dispatch a replacement", async () => {
  let calls = 0;
  await assert.rejects(
    exitGoalMode({
      snapshot: exitSnapshot("paused"),
      clearHostGoal: async () => {
        calls++;
        throw new Error("connection lost");
      },
      isCurrentScope: () => true,
      clearDraftSelection: () => {
        assert.fail("must retain draft");
      },
    }),
    /connection lost/,
  );
  assert.equal(calls, 1);
});

test("local-only Goal closes synchronously without a Host command", async () => {
  let selected = true;
  const pending = exitGoalMode({
    snapshot: null,
    clearHostGoal: async () => {
      assert.fail("local draft has no Host Goal");
    },
    isCurrentScope: () => true,
    clearDraftSelection: () => {
      selected = false;
    },
  });
  assert.equal(selected, false);
  await pending;
});

test("unfinished Goal blocks activating plugin session modes while allowing turning them off", () => {
  const activeGoalSnap = {
    goal: { status: "active" as const },
    queue: { items: [] },
  } as unknown as Parameters<typeof goalModeSwitchBlocked>[0];
  assert.equal(
    goalModeSwitchBlocked(
      activeGoalSnap,
      encodePluginModeSwitch({ pluginId: "picode-plan@picode-local", modeId: "plan" }),
    ),
    true,
  );
  assert.equal(goalModeSwitchBlocked(activeGoalSnap, encodePluginModeSwitch(null)), false);
});
