import assert from "node:assert/strict";
import { access, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { conversationDeltaSchema } from "@picode/shared/picode-protocol-v4";
import { CommandBridge, sendDelivery } from "./command-bridge.js";
import { createHostExtensionUi } from "./extension-ui-bridge.js";
import { ExtensionUiHost } from "./extension-ui-host.js";
import { FakePiSession } from "./fake-session.js";
import { HostQueue } from "./host-queue.js";
import { PluginGuiHub } from "./plugin-gui-hub.js";
import { PluginViewRegistry } from "./plugin-adapters/registry.js";
import { mapPiToolName } from "./presentation.js";
import { PiToV4Projector } from "./projector.js";
import {
  isAnnotationReviewDone,
  isAnnotationReviewNotice,
  isPlannotatorReviewDismissed,
} from "./plan-review-signal.js";
import { gateTool } from "./permission-gate.js";
import { HostSessionRegistry } from "./session-registry.js";
import { contextUsagePublish } from "./types.js";

test("finished ask_user_question clears the waiting interaction", () => {
  const projector = new PiToV4Projector("s1", "e1");
  projector.apply({ type: "agent_start" });
  projector.apply({
    type: "tool_execution_start",
    toolCallId: "c1",
    toolName: "ask_user_question",
    args: {},
  });
  projector.replaceInteractions([
    {
      interactionId: "q1",
      kind: "userInput",
      anchorRowId: null,
      createdAt: 1,
      payload: {
        kind: "userInput",
        prompt: "哪一种？",
        freeText: false,
        questions: [
          {
            question: "哪一种？",
            header: "Ask",
            options: [{ value: "A", label: "A" }],
          },
        ],
      },
    },
  ]);
  assert.equal(projector.getSnapshot().pendingInteractions.length, 1);
  projector.apply({
    type: "tool_execution_end",
    toolCallId: "c1",
    toolName: "ask_user_question",
    result: { content: [{ text: "User has answered your questions: \"哪一种？\"=\"A\"" }] },
  });
  assert.equal(projector.getSnapshot().pendingInteractions.length, 0);
  const row = projector.getSnapshot().rows.window.find((item) => item.kind === "toolCall");
  assert.equal(row?.kind === "toolCall" ? row.status : "", "success");
});

test("finishing one native ask leaves a concurrent question pending", () => {
  const projector = new PiToV4Projector("s1", "e1");
  projector.apply({ type: "agent_start" });
  projector.replaceInteractions(["c1", "c2"].map((toolCallId) => ({
    interactionId: `ask:${toolCallId}`,
    kind: "userInput",
    anchorRowId: null,
    createdAt: 1,
    payload: {
      kind: "userInput",
      prompt: "Choose",
      freeText: false,
      toolName: "AskUserQuestion",
      toolCallId,
    },
  })));
  projector.apply({ type: "tool_execution_end", toolCallId: "c1", toolName: "ask_user_question" });
  assert.deepEqual(
    projector.getSnapshot().pendingInteractions.map((item) => item.interactionId),
    ["ask:c2"],
  );
});

test("replaying an old ask does not clear a live question", () => {
  const projector = new PiToV4Projector("s1", "e1");
  projector.replaceInteractions([
    {
      interactionId: "live",
      kind: "userInput",
      anchorRowId: null,
      createdAt: 1,
      payload: {
        kind: "userInput",
        prompt: "还在问",
        freeText: false,
        toolName: "AskUserQuestion",
        questions: [
          { question: "还在问", header: "Ask", options: [{ value: "A", label: "A" }] },
        ],
      },
    },
  ]);
  projector.replay([
    {
      type: "tool_execution_start",
      toolCallId: "old",
      toolName: "ask_user_question",
      args: {},
    },
    {
      type: "tool_execution_end",
      toolCallId: "old",
      toolName: "ask_user_question",
      result: { content: [{ text: "done" }] },
    },
  ]);
  assert.equal(projector.getSnapshot().pendingInteractions[0]?.interactionId, "live");
});

test("maps builtin pi tool names", () => {
  assert.equal(mapPiToolName("read"), "Read");
  assert.equal(mapPiToolName("bash"), "Bash");
  assert.equal(mapPiToolName("powershell"), "Bash");
  assert.equal(mapPiToolName("edit"), "Edit");
  assert.equal(mapPiToolName("write"), "Write");
  assert.equal(mapPiToolName("grep"), "Grep");
  assert.equal(mapPiToolName("find"), "Glob");
  assert.equal(mapPiToolName("weird_ext"), "weird_ext");
  assert.equal(mapPiToolName("agent", true), "Agent");
  assert.equal(mapPiToolName("agent", false), "agent");
  assert.equal(mapPiToolName(undefined), "Tool");
});

test("a bare slash command does not name the session", () => {
  const projector = new PiToV4Projector("s1", "e1");
  projector.apply({
    type: "message_start",
    message: { role: "user", content: "/plannotator-plan-mode", id: "u0" },
  });
  assert.equal(projector.getSnapshot().meta.title, "");
  projector.apply({
    type: "message_start",
    message: { role: "user", content: "修登录", id: "u1" },
  });
  assert.equal(projector.getSnapshot().meta.title, "修登录");
  assert.equal(projector.setTitle("/plannotator-plan-mode", "generated").length, 0);
  assert.equal(projector.getSnapshot().meta.title, "修登录");
  projector.setTitle("手改标题", "custom");
  assert.equal(projector.setTitle("自动标题", "generated").length, 0);
  assert.equal(projector.getSnapshot().meta.title, "手改标题");
  assert.equal(projector.getSnapshot().meta.titleSource, "custom");
});

test("first user message names the session and reload replaces rows", () => {
  const projector = new PiToV4Projector("s1", "e1");
  projector.apply({ type: "agent_start" });
  projector.apply({
    type: "message_start",
    message: { role: "user", content: "文件夹下有什么", id: "u1" },
  });
  assert.equal(projector.getSnapshot().meta.title, "文件夹下有什么");
  projector.reload([
    { type: "agent_start" },
    { type: "message_start", message: { role: "user", content: "kept", id: "u2" } },
  ]);
  const texts = projector
    .getSnapshot()
    .rows.window.filter((row) => row.kind === "userInput")
    .map((row) => (row.kind === "userInput" ? row.text : ""));
  assert.deepEqual(texts, ["kept"]);
});

test("toolcall_start without a name does not throw", () => {
  const projector = new PiToV4Projector("s1", "e1", { profile: "continuous" });
  projector.apply({ type: "agent_start" });
  projector.apply({
    type: "message_update",
    assistantMessageEvent: { type: "toolcall_start", contentIndex: 0, id: "c1" },
  });
  projector.apply({
    type: "message_update",
    assistantMessageEvent: {
      type: "toolcall_end",
      contentIndex: 0,
      toolCall: { id: "c1", name: "bash", arguments: { command: "echo hi" } },
    },
  });
  const tool = projector.getSnapshot().rows.window.find((row) => row.kind === "toolCall");
  assert.equal(tool && tool.kind === "toolCall" ? tool.toolName : "", "Bash");
});

test("context usage publishes while the turn is still running", () => {
  assert.equal(
    contextUsagePublish({
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "a" },
    }),
    "soon",
  );
  assert.equal(contextUsagePublish({ type: "message_end", message: { role: "assistant" } }), "now");
  assert.equal(
    contextUsagePublish({ type: "tool_execution_end", toolCallId: "c1", toolName: "read" }),
    "now",
  );
  assert.equal(contextUsagePublish({ type: "compaction_end" }), "now");
  assert.equal(contextUsagePublish({ type: "agent_end" }), "now");
  assert.equal(contextUsagePublish({ type: "agent_end", willRetry: true }), "no");
  assert.equal(contextUsagePublish({ type: "agent_start" }), "no");
});

test("context usage is a ring input and ignores an unchanged value", () => {
  const projector = new PiToV4Projector("s1", "e1");
  const first = projector.setContextUsage(1200, 8000);
  assert.equal(projector.getSnapshot().usage.contextWindow?.usedTokens, 1200);
  assert.equal(projector.getSnapshot().usage.contextWindow?.maxTokens, 8000);
  assert.equal(first.length > 0, true);
  assert.equal(projector.setContextUsage(1200, 8000).length, 0);
});

test("turn transitions publish routing from the new phase for live and replayed history", () => {
  for (const followupMode of ["queue", "guide"] as const) {
    for (const replay of [false, true]) {
      const projector = new PiToV4Projector("s", "epoch");
      projector.setConfig({ followupMode });
      const start = { type: "agent_start" as const };
      if (replay) projector.replay([start]);
      else projector.apply(start);
      assert.equal(
        projector.getSnapshot().inputRouting.mode,
        followupMode === "queue" ? "enqueue" : "guide",
      );
      const end = { type: "agent_settled" as const };
      if (replay) projector.replay([end]);
      else projector.apply(end);
      assert.equal(projector.getSnapshot().control.phase, "completedSuccess");
      assert.equal(projector.getSnapshot().inputRouting.mode, "startNow");
    }
  }
});

test("settled routing retains the paused queue choice", () => {
  const projector = new PiToV4Projector("s", "epoch");
  const queue = new HostQueue();
  queue.autoDrain = false;
  queue.enqueue(
    queue.createItem({
      sourceCommandId: "queued",
      clientId: "c",
      text: "next",
      admitted: "queue",
    }),
  );
  projector.replaceQueue(queue.snapshot());
  projector.apply({ type: "agent_start" });
  assert.equal(projector.getSnapshot().inputRouting.mode, "enqueue");
  projector.apply({ type: "agent_settled" });
  assert.equal(projector.getSnapshot().inputRouting.mode, "choice");
});

test("projects text, tools, abort, compact", () => {
  const projector = new PiToV4Projector("s1", "e1", { profile: "continuous" });
  projector.apply({ type: "agent_start" });
  projector.apply({
    type: "message_start",
    message: { role: "user", content: "hi" },
  });
  projector.apply({
    type: "message_update",
    assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "hello" },
  });
  projector.apply({
    type: "message_update",
    assistantMessageEvent: { type: "toolcall_start", contentIndex: 1, id: "c1", toolName: "read" },
  });
  projector.apply({
    type: "tool_execution_start",
    toolCallId: "c1",
    toolName: "read",
    args: { path: "a.ts" },
  });
  projector.apply({
    type: "tool_execution_end",
    toolCallId: "c1",
    toolName: "read",
    result: { content: [{ text: "file" }] },
  });
  projector.markAborted();
  projector.apply({ type: "compaction_start" });
  projector.apply({
    type: "compaction_end",
    result: { summary: "kept the greeting", tokensBefore: 10, estimatedTokensAfter: 2 },
  });
  projector.apply({ type: "agent_settled" });
  const kinds = projector.getSnapshot().rows.window.map((row) => row.kind);
  assert.deepEqual(kinds, [
    "turnHeader",
    "userInput",
    "assistantText",
    "toolCall",
    "timelineMarker",
  ]);
  const tool = projector.getSnapshot().rows.window.find((row) => row.kind === "toolCall");
  assert.equal(tool && tool.kind === "toolCall" ? tool.toolName : "", "Read");
  const header = projector.getSnapshot().rows.window[0];
  assert.equal(header && header.kind === "turnHeader" ? header.state : "", "completedInterrupted");
  const compact = projector.getSnapshot().rows.window.find((row) => row.kind === "timelineMarker");
  assert.equal(
    compact && compact.kind === "timelineMarker" && compact.marker.type === "compact"
      ? compact.marker.summary
      : "",
    "kept the greeting",
  );
});

test("idle compaction can be stopped and then clears the stop control", () => {
  const projector = new PiToV4Projector("s1", "e1");
  projector.apply({ type: "compaction_start" });
  assert.equal(projector.getSnapshot().control.canStop, true);
  assert.equal(projector.getSnapshot().control.stopTargetKind, "compact");
  const running = projector.getSnapshot().rows.window.find((row) => row.kind === "timelineMarker");
  assert.equal(
    running && running.kind === "timelineMarker" ? running.lane : "",
    "turnTailBoundary",
  );
  projector.apply({ type: "compaction_end", aborted: true });
  assert.equal(projector.getSnapshot().control.canStop, false);
  assert.equal(projector.getSnapshot().control.stopTargetKind, "unknown");
  const compact = projector.getSnapshot().rows.window.find((row) => row.kind === "timelineMarker");
  assert.equal(
    compact && compact.kind === "timelineMarker" && compact.marker.type === "compact"
      ? compact.marker.status
      : "",
    "cancelled",
  );
});

test("compact failure keeps the Pi reason on the marker and the composer banner", () => {
  const projector = new PiToV4Projector("s1", "e1");
  projector.apply({ type: "compaction_start" });
  projector.apply({
    type: "compaction_end",
    errorMessage: "Compaction failed: Nothing to compact (session too small)",
  });
  const compact = projector.getSnapshot().rows.window.find((row) => row.kind === "timelineMarker");
  assert.equal(
    compact && compact.kind === "timelineMarker" && compact.marker.type === "compact"
      ? compact.marker.status
      : "",
    "failed",
  );
  assert.equal(
    compact && compact.kind === "timelineMarker" && compact.marker.type === "compact"
      ? compact.marker.error
      : "",
    "Nothing to compact (session too small)",
  );
  assert.equal(projector.getSnapshot().control.lastError?.code, "fault.compact");
  assert.match(projector.getSnapshot().control.lastError?.message ?? "", /Nothing to compact/);
});

test("retry keeps one working turn and shows the final error", () => {
  const projector = new PiToV4Projector("s1", "e1");
  projector.apply({ type: "agent_start" });
  projector.apply({
    type: "message_start",
    message: { role: "user", content: "hi", id: "u1" },
  });
  projector.apply({
    type: "message_end",
    message: { role: "assistant", stopReason: "error", errorMessage: "anthropic 404" },
  });
  projector.apply({ type: "agent_end", willRetry: true });
  projector.apply({ type: "agent_start" });
  const mid = projector.getSnapshot();
  assert.equal(mid.rows.window.filter((row) => row.kind === "turnHeader").length, 1);
  assert.equal(mid.control.phase, "running");
  assert.equal(
    mid.rows.window.some((row) => row.kind === "assistantText"),
    false,
  );
  projector.apply({
    type: "message_end",
    message: { role: "assistant", stopReason: "error", errorMessage: "still anthropic" },
  });
  projector.apply({ type: "agent_end" });
  const done = projector.getSnapshot();
  assert.equal(done.rows.window.filter((row) => row.kind === "turnHeader").length, 1);
  assert.equal(done.control.phase, "error");
  const failedHeader = done.rows.window.find((row) => row.kind === "turnHeader");
  assert.equal(failedHeader && failedHeader.kind === "turnHeader" ? failedHeader.state : "", "failed");
  assert.equal(
    done.rows.window.some((row) => row.kind === "assistantText"),
    false,
  );
  assert.equal(done.control.lastError?.message, "still anthropic");
  assert.equal(done.control.apiRetry, null);
  projector.apply({ type: "agent_settled" });
  assert.equal(projector.getSnapshot().control.lastError?.message, "still anthropic");
});

test("retry shows a count and the final error stays one sentence", () => {
  const projector = new PiToV4Projector("s1", "e1");
  projector.apply({ type: "agent_start" });
  const raw =
    '503 {"type":"error","error":{"type":"api_error","message":"Gateway routing failed","request_id":"abc"}}';
  projector.apply({
    type: "message_end",
    message: { role: "assistant", stopReason: "error", errorMessage: raw },
  });
  projector.apply({ type: "agent_end", willRetry: true });
  projector.apply({
    type: "auto_retry_start",
    attempt: 1,
    maxAttempts: 3,
    delayMs: 1000,
    errorMessage: raw,
  });
  const mid = projector.getSnapshot();
  assert.equal(mid.control.phase, "running");
  assert.equal(mid.rows.window.filter((row) => row.kind === "turnHeader").length, 1);
  assert.equal(mid.control.apiRetry?.attempt, 1);
  assert.equal(mid.control.apiRetry?.maxAttempts, 4);
  assert.equal(mid.control.apiRetry?.failures?.[0]?.message, "503 Gateway routing failed");
  assert.equal(
    mid.rows.window.some((row) => row.kind === "assistantText"),
    false,
  );
  projector.apply({
    type: "message_end",
    message: { role: "assistant", stopReason: "error", errorMessage: raw },
  });
  projector.apply({ type: "agent_end" });
  const done = projector.getSnapshot();
  assert.equal(
    done.rows.window.some((row) => row.kind === "assistantText"),
    false,
  );
  assert.equal(done.control.lastError?.message, "503 Gateway routing failed");
  assert.match(done.control.lastError?.detail ?? "", /1\. 503 Gateway routing failed/);
  assert.match(done.control.lastError?.detail ?? "", /Gateway routing failed","request_id"/);
  assert.equal(done.control.apiRetry, null);
});

test("stop during retry stays aborted when the next attempt starts", () => {
  const projector = new PiToV4Projector("s1", "e1");
  projector.apply({ type: "agent_start" });
  projector.apply({ type: "agent_end", willRetry: true });
  projector.apply({
    type: "auto_retry_start",
    attempt: 1,
    maxAttempts: 3,
    delayMs: 1000,
    errorMessage: "Connection error.",
  });
  projector.markAborted();
  projector.apply({ type: "agent_start" });
  assert.equal(projector.wantsStop(), true);
  assert.equal(projector.getSnapshot().control.phase, "running");
  projector.apply({ type: "agent_end" });
  projector.apply({ type: "agent_settled" });
  const done = projector.getSnapshot();
  assert.equal(done.control.phase, "completedInterrupted");
  assert.equal(done.control.canStop, false);
  assert.equal(projector.wantsStop(), false);
});

test("generic plugin review hold keeps turn working until settled, mode exits, or aborted", () => {
  const projector = new PiToV4Projector("s1", "e1");
  projector.apply({ type: "agent_start", at: 1_000 });
  projector.beginReviewHold("picode-plan@picode-local", "plan-review", { modeId: "plan" });
  projector.apply({ type: "agent_end", at: 1_600 });
  const waiting = projector.getSnapshot();
  const waitingHeader = waiting.rows.window.find((row) => row.kind === "turnHeader");
  assert.equal(waitingHeader && waitingHeader.kind === "turnHeader" ? waitingHeader.state : "", "running");
  assert.equal(
    waitingHeader && waitingHeader.kind === "turnHeader" ? waitingHeader.endedAt : 0,
    undefined,
  );
  assert.equal(waiting.control.phase, "completedSuccess");
  assert.equal(waiting.control.canStop, true);
  assert.equal(waiting.inputRouting.mode, "enqueue");

  projector.settleReviewHold("picode-plan@picode-local", "plan-review", 2_600);
  const decided = projector.getSnapshot();
  const header = decided.rows.window.find((row) => row.kind === "turnHeader");
  assert.equal(header && header.kind === "turnHeader" ? header.state : "", "completedSuccess");
  assert.equal(header && header.kind === "turnHeader" ? header.activeMs : 0, 1_600);
  assert.equal(decided.control.canStop, false);
  assert.equal(decided.inputRouting.mode, "startNow");
});

test("exiting plugin mode settles review holds bound to that mode", () => {
  const projector = new PiToV4Projector("s1", "e1");
  projector.apply({ type: "agent_start", at: 1_000 });
  projector.beginReviewHold("picode-plan@picode-local", "plan-review", { modeId: "plan" });
  projector.apply({ type: "agent_end", at: 1_500 });
  projector.settleReviewHoldsForMode("picode-plan@picode-local", "plan", 2_000);
  const header = projector.getSnapshot().rows.window.find((row) => row.kind === "turnHeader");
  assert.equal(header && header.kind === "turnHeader" ? header.state : "", "completedSuccess");
});

test("an aborted turn clears pending plugin review holds", () => {
  const projector = new PiToV4Projector("s1", "e1");
  projector.apply({ type: "agent_start", at: 1_000 });
  projector.beginReviewHold("picode-plan@picode-local", "plan-review", { modeId: "plan" });
  projector.markAborted();
  projector.apply({ type: "agent_end" });
  const header = projector.getSnapshot().rows.window.find((row) => row.kind === "turnHeader");
  assert.equal(
    header && header.kind === "turnHeader" ? header.state : "",
    "completedInterrupted",
  );
});

test("session registry synchronizes plugin mode, tool policy, gui handle, and review hold", async () => {
  const root = await mkdtemp(join(tmpdir(), "picode-mode-registry-"));
  const hub = new PluginGuiHub();
  const fakes = new Map<string, FakePiSession>();
  const promptSections: Array<string | undefined> = [];
  const registry = new HostSessionRegistry({
    storageRoot: root,
    pluginGuiHub: hub,
    capabilities: {
      listSubagents: async () => [],
      listPluginModes: async () => [
        {
          pluginId: "picode-plan@picode-local",
          modeId: "plan",
          exclusive: true,
          exclusiveGroup: "session-mode",
          promptSection: "Plan before editing",
        },
      ],
      capabilityBindings: async () => [
        {
          pluginId: "picode-plan@picode-local",
          epoch: 1,
          installDigest: "d".repeat(64),
          modeBound: true,
          capabilities: ["toolPolicy"],
          contributions: [
            {
              id: "plan-readonly",
              kind: "toolPolicy",
              version: 1,
              required: true,
              whenMode: "plan",
              readOnly: true,
              denyShell: true,
              tools: ["plan_submit"],
              pathPatterns: [],
            },
          ],
        },
      ],
    },
    createSession: async (input) => {
      const fake = new FakePiSession(input.sessionId);
      fake.setPluginModePromptSection = (section) => {
        promptSections.push(section);
      };
      fakes.set(input.sessionId, fake);
      return fake;
    },
  });
  try {
    const hosted = await registry.create({ workspacePath: root });
    const minted = hub.mintSessionHandle({
      pluginId: "picode-plan@picode-local",
      workspaceKey: hosted.identity,
      sessionId: hosted.sessionId,
    });
    const otherMinted = hub.mintSessionHandle({
      pluginId: "other@picode-local",
      workspaceKey: hosted.identity,
      sessionId: hosted.sessionId,
    });
    const seen: Array<[boolean, string | null]> = [];
    minted.handle.onModeChange((active, modeId) => seen.push([active, modeId]));

    await hosted.setPluginSessionMode({ pluginId: "picode-plan@picode-local", modeId: "plan" });
    assert.deepEqual(hosted.getPluginSessionMode(), {
      pluginId: "picode-plan@picode-local",
      modeId: "plan",
    });
    assert.deepEqual(minted.handle.getActiveMode(), {
      pluginId: "picode-plan@picode-local",
      modeId: "plan",
    });
    assert.deepEqual(seen, [[true, "plan"]]);
    assert.equal(promptSections.at(-1), "Plan before editing");
    assert.deepEqual(hosted.projector.getSnapshot().config.activePluginMode, {
      pluginId: "picode-plan@picode-local",
      modeId: "plan",
    });
    // 模式激活时工具策略立即生效
    await assert.rejects(
      () => hosted.capabilities!.checkToolPolicy("write", { path: "a.ts" }),
      /read-only mode blocks tool write/,
    );
    // 其他插件既无权关闭也无权抢占当前插件模式
    assert.equal(await otherMinted.handle.requestModeChange(null), false);
    assert.equal(await otherMinted.handle.requestModeChange("other-mode"), false);
    assert.deepEqual(hosted.getPluginSessionMode(), {
      pluginId: "picode-plan@picode-local",
      modeId: "plan",
    });
    // 已销毁句柄调用 settleReviewHold 不得误结算新活跃 hold
    const staleMinted = hub.mintSessionHandle({
      pluginId: "picode-plan@picode-local",
      workspaceKey: hosted.identity,
      sessionId: hosted.sessionId,
    });
    staleMinted.dispose();
    // 发起 reviewHold 并在自身请求退出模式时自动结算
    const fake = fakes.get(hosted.sessionId)!;
    fake.emit({ type: "agent_start", at: 1_000 });
    minted.handle.beginReviewHold("plan-review", { modeId: "plan" });
    fake.emit({ type: "agent_end", at: 1_200 });
    staleMinted.handle.settleReviewHold("plan-review");
    const heldHeader = hosted.projector
      .getSnapshot()
      .rows.window.find((row) => row.kind === "turnHeader");
    assert.equal(heldHeader && heldHeader.kind === "turnHeader" ? heldHeader.state : "", "running");

    assert.equal(await minted.handle.requestModeChange(null), true);
    assert.equal(hosted.getPluginSessionMode(), null);
    assert.deepEqual(seen, [
      [true, "plan"],
      [false, null],
    ]);
    assert.equal(promptSections.at(-1), undefined);
    const settledHeader = hosted.projector
      .getSnapshot()
      .rows.window.find((row) => row.kind === "turnHeader");
    assert.equal(
      settledHeader && settledHeader.kind === "turnHeader" ? settledHeader.state : "",
      "completedSuccess",
    );
    // 模式退出后写工具恢复
    await hosted.capabilities!.checkToolPolicy("write", { path: "a.ts" });

    minted.dispose();
    otherMinted.dispose();
    await hosted.dispose();
  } finally {
    hub.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("late-enabled mode plugin refreshes toolPolicy on activation and fails closed if missing", async () => {
  const root = await mkdtemp(join(tmpdir(), "picode-late-mode-"));
  let pluginEnabled = false;
  let providePolicy = true;
  const registry = new HostSessionRegistry({
    storageRoot: root,
    capabilities: {
      listSubagents: async () => [],
      listPluginModes: async () =>
        pluginEnabled
          ? [
              {
                pluginId: "picode-plan@picode-local",
                modeId: "plan",
                exclusive: true,
                hasToolPolicy: true,
              },
            ]
          : [],
      capabilityBindings: async () =>
        pluginEnabled && providePolicy
          ? [
              {
                pluginId: "picode-plan@picode-local",
                epoch: 1,
                installDigest: "e".repeat(64),
                modeBound: true,
                capabilities: ["toolPolicy"],
                contributions: [
                  {
                    id: "plan-readonly",
                    kind: "toolPolicy",
                    version: 1,
                    required: true,
                    whenMode: "plan",
                    readOnly: true,
                    denyShell: true,
                    tools: ["plan_submit"],
                    pathPatterns: [],
                  },
                ],
              },
            ]
          : [],
    },
    createSession: async (input) => new FakePiSession(input.sessionId),
  });
  try {
    // 建会话时插件尚未启用（模拟已有会话或预热会话）。
    const hosted = await registry.create({ workspacePath: root });
    assert.equal(hosted.capabilities, undefined);

    // 插件稍后启用但缺少 toolPolicy：fail-closed 拒绝激活。
    pluginEnabled = true;
    providePolicy = false;
    await assert.rejects(
      () => hosted.setPluginSessionMode({ pluginId: "picode-plan@picode-local", modeId: "plan" }),
      /requires its tool policy/,
    );
    assert.equal(hosted.getPluginSessionMode(), null);

    // 策略就绪后再激活：动态刷新并立即拦截写工具与大小写混写壳工具。
    providePolicy = true;
    await hosted.setPluginSessionMode({ pluginId: "picode-plan@picode-local", modeId: "plan" });
    await assert.rejects(
      () => hosted.capabilities!.checkToolPolicy("write", { path: "a.ts" }),
      /read-only mode blocks tool write/,
    );
    await assert.rejects(
      () => hosted.capabilities!.checkToolPolicy("Bash", { command: "ls" }),
      /denies shell/,
    );
    await hosted.dispose();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("plannotator feedback stays a user message", () => {
  const projector = new PiToV4Projector("s1", "e1");
  projector.apply({ type: "agent_start", at: 1_000 });
  const feedback =
    "Plannotator: hello world.html (pn-1ef1dc) — Feedback · 1 comment.\n\n# Markdown Annotations";
  projector.apply({
    type: "message_start",
    message: { role: "user", content: feedback, id: "u-review" },
  });
  const users = projector
    .getSnapshot()
    .rows.window.filter((row) => row.kind === "userInput")
    .map((row) => (row.kind === "userInput" ? row.text : ""));
  assert.deepEqual(users, [feedback]);
  assert.equal(isPlannotatorReviewDismissed("Annotation closed (no feedback)."), true);
  assert.equal(isPlannotatorReviewDismissed("Annotation opened"), false);
  // 只有 Done（批准 / 空批注）算收口；直接关掉页面、代码审查、计划审查都不关 UI 设计模式。
  assert.equal(isAnnotationReviewDone("Annotation approved."), true);
  assert.equal(isAnnotationReviewDone("Annotation closed (no feedback)."), true);
  assert.equal(isAnnotationReviewDone("Annotation session closed."), false);
  assert.equal(isAnnotationReviewDone("Code review closed (no feedback)."), false);
  assert.equal(isAnnotationReviewNotice("Annotation session closed."), true);
  assert.equal(isAnnotationReviewNotice("Annotation opened"), false);
});

test("恢复会话时投影档位读 Pi 活事实与模型档位表，而不是硬编码 medium", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pi-host-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const registry = new HostSessionRegistry({
    storageRoot: root,
    nativeSessionsRoot: join(root, "pi-sessions"),
    createSession: async (input) => {
      const fake = new FakePiSession(input.sessionId, input.sessionFile);
      // 模拟 Pi 已恢复的档位，模型只支持 low/high/max。
      fake.currentModel = { providerId: "lens", modelId: "free/deepseek-v4.1-flash" };
      fake.thinkingLevel = "high";
      fake.thoughtLevelValues = ["low", "high", "max"];
      return fake;
    },
  });
  const hosted = await registry.create({ workspacePath: root });
  t.after(() => hosted.dispose());
  const config = hosted.projector.getSnapshot().config;
  assert.equal(config.thought, "high");
  assert.deepEqual(config.thoughtLevels, ["low", "high", "max"]);
  assert.equal(config.thoughtLevels.includes(config.thought), true);
});

test("PLANNOTATOR_BROWSER=none 时审查页地址从通知进内置浏览器", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-host-"));
  const fakes = new Map<string, FakePiSession>();
  const registry = new HostSessionRegistry({
    storageRoot: root,
    nativeSessionsRoot: join(root, "pi-sessions"),
    redirectPlannotatorToEmbeddedBrowser: true,
    createSession: async (input) => {
      const fake = new FakePiSession(input.sessionId, input.sessionFile);
      fakes.set(input.sessionId, fake);
      return fake;
    },
  });
  const previous = process.env.PLANNOTATOR_BROWSER;
  // 上游 0.28.22 起 none 值不再 spawn 任何浏览器，spawn 拦截拿不到地址。
  process.env.PLANNOTATOR_BROWSER = "none";
  try {
    const hosted = await registry.create({ workspacePath: root });
    const fake = fakes.get(hosted.sessionId);
    assert.ok(fake);
    const opened: string[] = [];
    const unsubscribe = hosted.onDeltas((deltas) => {
      for (const delta of deltas) {
        if (delta.op === "embeddedBrowser.open") opened.push(delta.url);
      }
    });
    const notify = (message: string) => {
      fake.emit({
        type: "extension_ui_request",
        id: "n1",
        method: "notify",
        message,
        notifyType: "info",
      });
    };
    const reviewUrl = "http://127.0.0.1:5300/plan-review/abc";
    notify(
      `Plannotator: plan review opened at ${reviewUrl}. Not opening a browser (PLANNOTATOR_BROWSER=none). You can keep chatting while it runs.`,
    );
    assert.deepEqual(opened, [reviewUrl]);
    // 同一个地址再来一条通知不开第二个页。
    notify(`Plannotator session ready: ${reviewUrl}`);
    assert.deepEqual(opened, [reviewUrl]);
    // 审查页关掉之后，同一个地址（固定端口时）可以再开一次。
    notify("Annotation closed (no feedback).");
    notify(`Plannotator session ready: ${reviewUrl}`);
    assert.deepEqual(opened, [reviewUrl, reviewUrl]);
    unsubscribe();
  } finally {
    if (previous === undefined) delete process.env.PLANNOTATOR_BROWSER;
    else process.env.PLANNOTATOR_BROWSER = previous;
    await rm(root, { recursive: true, force: true });
  }
});

test("ui design review stays working until the mode ends", () => {
  const projector = new PiToV4Projector("s1", "e1");
  projector.apply({ type: "agent_start", at: 1_000 });
  projector.holdDesignReview();
  projector.apply({ type: "agent_end", at: 1_600 });
  const waiting = projector.getSnapshot();
  const waitingHeader = waiting.rows.window.find((row) => row.kind === "turnHeader");
  assert.equal(waitingHeader && waitingHeader.kind === "turnHeader" ? waitingHeader.state : "", "running");
  assert.equal(waiting.control.phase, "completedSuccess");
  assert.equal(waiting.control.canStop, true);

  projector.replaceStatuses([{ key: "ui-design", text: "UI 设计" }]);
  const stillDesigning = projector.getSnapshot().rows.window.find((row) => row.kind === "turnHeader");
  assert.equal(
    stillDesigning && stillDesigning.kind === "turnHeader" ? stillDesigning.state : "",
    "running",
  );

  projector.replaceStatuses([]);
  const finished = projector.getSnapshot().rows.window.find((row) => row.kind === "turnHeader");
  assert.equal(finished && finished.kind === "turnHeader" ? finished.state : "", "completedSuccess");
});

test("message_end + agent_end flushes assistant text", () => {
  const projector = new PiToV4Projector("s1", "e1", { profile: "continuous" });
  projector.apply({ type: "agent_start" });
  projector.apply({
    type: "message_end",
    message: {
      role: "assistant",
      content: [
        { type: "thinking", thinking: "n" },
        { type: "text", text: "pong" },
      ],
    },
  });
  projector.apply({ type: "agent_end" });
  const snap = projector.getSnapshot();
  const text = snap.rows.window.find((row) => row.kind === "assistantText");
  assert.equal(text && text.kind === "assistantText" ? text.text : "", "pong");
  assert.equal(snap.control.phase, "completedSuccess");
});

test("replayable streams tool progress not inputText", () => {
  const projector = new PiToV4Projector("s1", "e1", { profile: "replayable" });
  projector.apply({ type: "agent_start" });
  const deltas = [
    ...projector.apply({
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "x" },
    }),
    ...projector.apply({
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "y" },
    }),
    ...projector.apply({
      type: "message_update",
      assistantMessageEvent: {
        type: "toolcall_start",
        contentIndex: 1,
        id: "c1",
        toolName: "bash",
      },
    }),
    ...projector.apply({
      type: "message_update",
      assistantMessageEvent: { type: "toolcall_delta", contentIndex: 1, delta: '{"c":1}' },
    }),
    ...projector.apply({
      type: "tool_execution_start",
      toolCallId: "c1",
      toolName: "bash",
    }),
    ...projector.apply({
      type: "tool_execution_update",
      toolCallId: "c1",
      toolName: "bash",
      partialResult: { content: [{ text: "out" }] },
    }),
  ];
  assert.equal(
    deltas.some((delta) => delta.op === "row.delta" && delta.path === "inputText"),
    false,
  );
  assert.equal(
    deltas.some((delta) => delta.op === "row.delta" && delta.path === "text"),
    true,
  );
  const tool = projector.getSnapshot().rows.window.find((row) => row.kind === "toolCall");
  assert.ok(tool && tool.kind === "toolCall" && tool.progress);
});

test("a send puts the plugin plannotator tool back into the declared loadout", async () => {
  // 插件只在它自己的 session_start 里激活这个工具，而绑 UI 是异步的；
  // 会话重放和阶段恢复还会重算列表。少了这一下，UI 设计模式那一轮里模型看不到它。
  const session = new FakePiSession("s");
  session.registeredTools = ["read", "plannotator"];
  session.activeTools = ["read"];
  const bridge = new CommandBridge(session, new HostQueue());
  await bridge.admitSend({
    text: "design a dialog",
    clientId: "c",
    commandId: "1",
    delivery: "startNow",
    streaming: false,
  });
  assert.deepEqual(session.activeTools, ["read", "plannotator"]);
  assert.deepEqual(session.prompts, ["design a dialog"]);
  // 用户关了插件工具开关时工具没注册，不许凭空造一个。
  const bare = new FakePiSession("s2");
  bare.registeredTools = ["read"];
  bare.activeTools = ["read"];
  await new CommandBridge(bare, new HostQueue()).admitSend({
    text: "hi",
    clientId: "c",
    commandId: "1",
    delivery: "startNow",
    streaming: false,
  });
  assert.deepEqual(bare.activeTools, ["read"]);
  assert.deepEqual(bare.toolLoadoutCalls, []);
});

test("an extension command returns before its dialog is answered", async () => {
  const session = new FakePiSession("s");
  session.slashCommands = [
    {
      name: "web-tools",
      description: "show config",
      inputHint: "/web-tools",
      source: "extension",
    },
  ];
  session.prompt = () => new Promise(() => undefined);
  const bridge = new CommandBridge(session, new HostQueue(), undefined, undefined, {
    uiReady: Promise.resolve(),
    run: async (_command, execute) => {
      await execute();
    },
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const result = await Promise.race([
    bridge.admitSend({
      text: "/web-tools --show",
      clientId: "c",
      commandId: "1",
      delivery: "startNow",
      streaming: false,
    }),
    new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error("extension command waited for its own dialog")), 200);
    }),
  ]);
  if (timer) clearTimeout(timer);
  assert.equal(result.kind, "handled");
});

test("an extension slash command runs while streaming and is not queued", async () => {
  const session = new FakePiSession("s");
  session.isStreaming = true;
  session.acceptPrompt = "handled";
  session.slashCommands = [
    {
      name: "web-tools",
      description: "show config",
      inputHint: "/web-tools",
      source: "extension",
    },
  ];
  const seen: string[] = [];
  const bridge = new CommandBridge(session, new HostQueue(), undefined, undefined, {
    run: async (command, execute) => {
      seen.push(command);
      await execute();
    },
  });
  const result = await bridge.admitSend({
    text: "/Web-Tools --show",
    clientId: "c",
    commandId: "1",
    delivery: "queue",
    streaming: true,
  });
  assert.equal(result.kind, "handled");
  assert.deepEqual(seen, ["web-tools"]);
  for (let i = 0; i < 5 && session.prompts.length === 0; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.deepEqual(session.prompts, ["/web-tools --show"]);
});

test("submission model is applied when the prompt starts, not while queued", async () => {
  const session = new FakePiSession("s");
  const queue = new HostQueue();
  const applied: string[] = [];
  const bridge = new CommandBridge(session, queue, async (selection) => {
    applied.push(`${selection.providerId}/${selection.modelId}`);
  });
  await bridge.admitSend({
    text: "now",
    clientId: "c",
    commandId: "1",
    delivery: "startNow",
    streaming: false,
    modelSelection: { providerId: "lens", modelId: "next" },
  });
  assert.deepEqual(applied, ["lens/next"]);
  session.isStreaming = true;
  await bridge.admitSend({
    text: "later",
    clientId: "c",
    commandId: "2",
    delivery: "queue",
    streaming: true,
    modelSelection: { providerId: "lens", modelId: "queued", thought: "high" },
  });
  assert.deepEqual(applied, ["lens/next"]);
  session.isStreaming = false;
  assert.equal(await bridge.drainNext(), true);
  assert.deepEqual(applied, ["lens/next", "lens/queued"]);
  assert.deepEqual(session.prompts, ["now", "later"]);
});

test("image attachments are sent as bytes and shown on the user row", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-image-"));
  const file = join(dir, "dot.png");
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  );
  await writeFile(file, png);
  try {
    const session = new FakePiSession("s");
    const queue = new HostQueue();
    const noted: string[][] = [];
    const bridge = new CommandBridge(session, queue, undefined, (refs) => {
      noted.push(refs.map((item) => item.ref));
    });
    const attachment = {
      type: "image" as const,
      path: file,
      filename: "dot.png",
      mimeType: "image/png",
      sizeBytes: png.length,
    };
    await bridge.admitSend({
      text: "see this",
      clientId: "c",
      commandId: "1",
      delivery: "startNow",
      streaming: false,
      attachments: [attachment],
    });
    assert.equal(session.promptImages[0]?.[0]?.data, png.toString("base64"));
    session.isStreaming = true;
    await bridge.admitSend({
      text: "later",
      clientId: "c",
      commandId: "2",
      delivery: "queue",
      streaming: true,
      attachments: [attachment],
    });
    session.isStreaming = false;
    assert.equal(await bridge.drainNext(), true);
    assert.equal(session.promptImages[1]?.[0]?.mimeType, "image/png");
    assert.deepEqual(noted, []);
    assert.deepEqual(session.promptOptions.map((options) => options?.picodeInput?.attachments?.map((ref) => ref.ref)), [[file], [file]]);
    const projector = new PiToV4Projector("s", "e1");
    projector.noteUserAttachments([
      { ref: file, fileName: "dot.png", mime: "image/png", bytes: png.length },
    ]);
    projector.apply({
      type: "message_start",
      message: { role: "user", content: [{ type: "text", text: "see this" }], id: "u1" },
    });
    const row = projector.getSnapshot().rows.window.find((item) => item.kind === "userInput");
    assert.equal(row?.kind, "userInput");
    if (row?.kind === "userInput") assert.equal(row.attachments?.[0]?.ref, file);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("resized image notes stay out of the user bubble", () => {
  const note =
    "[Image: original 2560x1392, displayed at 2000x1088. Multiply coordinates by 1.28 to map to original image.]";
  const projector = new PiToV4Projector("s", "e1");
  projector.apply({
    type: "message_start",
    message: {
      role: "user",
      content: [{ type: "text", text: `\u6700\u65b0\u7684\u6d88\u606f\u548c\u8f93\u5165\u6846\u592a\u9760\u8fd1\u4e86\n\n${note}` }],
      id: "u1",
    },
  });
  const row = projector.getSnapshot().rows.window.find((item) => item.kind === "userInput");
  assert.equal(row?.kind === "userInput" ? row.text : "", "\u6700\u65b0\u7684\u6d88\u606f\u548c\u8f93\u5165\u6846\u592a\u9760\u8fd1\u4e86");
  assert.equal(projector.getSnapshot().meta.title, "\u6700\u65b0\u7684\u6d88\u606f\u548c\u8f93\u5165\u6846\u592a\u9760\u8fd1\u4e86");

  const omitted = "[Image omitted: could not be resized below the inline image size limit.]";
  projector.apply({
    type: "message_start",
    message: { role: "user", content: `\u770b\u4e0d\u89c1\n\n${omitted}\n[Image converted from image/bmp to image/png.]`, id: "u2" },
  });
  const rows = projector
    .getSnapshot()
    .rows.window.filter((item) => item.kind === "userInput");
  assert.equal(rows.at(-1)?.kind === "userInput" ? rows.at(-1)?.text : "", `\u770b\u4e0d\u89c1\n\n${omitted}`);
});

test("dragged text files are included in the model prompt", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-file-"));
  const file = join(dir, "note.txt");
  await writeFile(file, "hello from the dropped file");
  try {
    const session = new FakePiSession("s");
    const queue = new HostQueue();
    const noted: string[][] = [];
    const bridge = new CommandBridge(session, queue, undefined, (refs) => {
      noted.push(refs.map((item) => item.ref));
    });
    const attachment = {
      type: "file" as const,
      path: file,
      filename: "note.txt",
      mimeType: "text/plain",
      sizeBytes: 26,
    };
    await bridge.admitSend({
      text: "look",
      clientId: "c",
      commandId: "1",
      delivery: "startNow",
      streaming: false,
      attachments: [attachment],
    });
    assert.match(session.prompts[0] ?? "", /hello from the dropped file/);
    assert.match(session.prompts[0] ?? "", /note\.txt/);
    session.isStreaming = true;
    await bridge.admitSend({
      text: "later",
      clientId: "c",
      commandId: "2",
      delivery: "queue",
      streaming: true,
      attachments: [attachment],
    });
    session.isStreaming = false;
    assert.equal(await bridge.drainNext(), true);
    assert.match(session.prompts[1] ?? "", /hello from the dropped file/);
    assert.deepEqual(noted, []);
    assert.deepEqual(session.promptOptions.map((options) => options?.picodeInput?.attachments?.map((ref) => ref.ref)), [[file], [file]]);
    const projector = new PiToV4Projector("s", "e1");
    projector.noteUserAttachments([
      { ref: file, fileName: "note.txt", mime: "text/plain", bytes: 26 },
    ]);
    projector.apply({
      type: "message_start",
      message: {
        role: "user",
        content: [{ type: "text", text: session.prompts[0] ?? "" }],
        id: "u1",
      },
    });
    const row = projector.getSnapshot().rows.window.find((item) => item.kind === "userInput");
    assert.equal(row?.kind === "userInput" ? row.text : "", "look");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("busy or compacting sends join the queue instead of prompting", () => {
  assert.equal(sendDelivery({ guide: false, phaseRunning: false, idle: true }), "startNow");
  assert.equal(sendDelivery({ guide: false, phaseRunning: true, idle: false }), "queue");
  assert.equal(sendDelivery({ guide: true, phaseRunning: true, idle: false }), "guide");
  assert.equal(sendDelivery({ guide: true, phaseRunning: false, idle: false }), "queue");
});

test("queued text is sent after compaction finishes", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-host-"));
  const fakes = new Map<string, FakePiSession>();
  const registry = new HostSessionRegistry({
    storageRoot: root,
    nativeSessionsRoot: join(root, "pi-sessions"),
    createSession: async (input) => {
      const fake = new FakePiSession(input.sessionId, input.sessionFile);
      fakes.set(input.sessionId, fake);
      return fake;
    },
  });
  try {
    const hosted = await registry.create({ workspacePath: root });
    const fake = fakes.get(hosted.sessionId);
    assert.ok(fake);
    await hosted.bridge.admitSend({
      text: "later",
      clientId: "c",
      commandId: "q1",
      delivery: "queue",
      streaming: false,
    });
    assert.deepEqual(fake.prompts, []);
    fake.isStreaming = true;
    fake.emit({ type: "compaction_end" });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(fake.prompts, []);
    fake.isStreaming = false;
    fake.emit({ type: "compaction_end", result: { summary: "ok" } });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(fake.prompts, ["later"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("agent_end while Pi is still streaming does not prompt or crash", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-host-"));
  const fakes = new Map<string, FakePiSession>();
  const registry = new HostSessionRegistry({
    storageRoot: root,
    nativeSessionsRoot: join(root, "pi-sessions"),
    createSession: async (input) => {
      const fake = new FakePiSession(input.sessionId, input.sessionFile);
      fakes.set(input.sessionId, fake);
      return fake;
    },
  });
  const crashes: unknown[] = [];
  const onCrash = (error: unknown) => {
    crashes.push(error);
  };
  process.on("unhandledRejection", onCrash);
  try {
    const hosted = await registry.create({ workspacePath: root });
    const fake = fakes.get(hosted.sessionId);
    assert.ok(fake);
    await hosted.bridge.admitSend({
      text: "hi",
      clientId: "c",
      commandId: "q1",
      delivery: "queue",
      streaming: true,
    });
    fake.isStreaming = true;
    fake.prompt = async () => {
      throw new Error(
        "Agent is already processing. Specify streamingBehavior ('steer' or 'followUp') to queue the message.",
      );
    };
    fake.emit({ type: "agent_end" });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(crashes, []);
    assert.deepEqual(fake.prompts, []);
    assert.equal(hosted.queue.snapshot().items[0]?.text, "hi");
  } finally {
    process.off("unhandledRejection", onCrash);
    await rm(root, { recursive: true, force: true });
  }
});

test("queued text is visible and removable before it is sent", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-host-"));
  const registry = new HostSessionRegistry({
    storageRoot: root,
    nativeSessionsRoot: join(root, "pi-sessions"),
    createSession: async (input) => new FakePiSession(input.sessionId, input.sessionFile),
  });
  try {
    const hosted = await registry.create({ workspacePath: root });
    const queuedTexts: string[][] = [];
    hosted.onDeltas((deltas) => {
      for (const delta of deltas) {
        const parsed = conversationDeltaSchema.safeParse(delta);
        assert.equal(parsed.success, true);
        if (!parsed.success || parsed.data.op !== "state.updated" || !parsed.data.patch.queue)
          continue;
        queuedTexts.push(parsed.data.patch.queue.items.map((item) => item.text));
      }
    });
    await hosted.bridge.admitSend({
      text: "hold this",
      clientId: "c",
      commandId: "q1",
      delivery: "queue",
      streaming: true,
    });
    assert.deepEqual(queuedTexts, []);
    hosted.projector.replaceQueue(hosted.queue.snapshot());
    assert.deepEqual(queuedTexts.at(-1), ["hold this"]);
    const id = hosted.queue.snapshot().items[0]?.queueItemId;
    assert.equal(typeof id, "string");
    assert.ok(hosted.queue.remove(id ?? ""));
    hosted.projector.replaceQueue(hosted.queue.snapshot());
    assert.deepEqual(queuedTexts.at(-1), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("inbox routes prompt/steer/queue without pi queue_update", async () => {
  const session = new FakePiSession("s");
  const queue = new HostQueue();
  const bridge = new CommandBridge(session, queue);
  session.isStreaming = false;
  const idle = await bridge.admitSend({
    text: "a",
    clientId: "c",
    commandId: "1",
    delivery: "startNow",
    streaming: false,
  });
  assert.equal(idle.kind, "prompt");
  session.isStreaming = true;
  const guided = await bridge.admitSend({
    text: "b",
    clientId: "c",
    commandId: "2",
    delivery: "guide",
    streaming: true,
  });
  assert.equal(guided.kind, "steer");
  const queued = await bridge.admitSend({
    text: "c",
    clientId: "c",
    commandId: "3",
    delivery: "queue",
    streaming: true,
  });
  assert.equal(queued.kind, "queued");
  assert.equal(session.followUps.length, 0);
  assert.deepEqual(queue.snapshot().items.map((item) => item.sourceCommandId), ["2", "3"]);
  await bridge.stop();
  await bridge.compact();
  assert.equal(session.aborted, true);
  assert.equal(session.compacted, true);
});

test("a follow-up while Pi is still streaming is queued instead of prompting", async () => {
  const session = new FakePiSession("s");
  const queue = new HostQueue();
  const bridge = new CommandBridge(session, queue);
  session.isStreaming = true;
  const queued = await bridge.admitSend({
    text: "hi",
    clientId: "c",
    commandId: "2",
    delivery: "startNow",
    streaming: false,
  });
  assert.equal(queued.kind, "queued");
  assert.deepEqual(session.prompts, []);
  assert.equal(await bridge.drainNext(), false);
  assert.equal(queue.snapshot().items.length, 1);
  session.isStreaming = false;
  assert.equal(await bridge.drainNext(), true);
  assert.deepEqual(session.prompts, ["hi"]);
});

test("a rejected drain puts the message back on the queue", async () => {
  const session = new FakePiSession("s");
  const queue = new HostQueue();
  const bridge = new CommandBridge(session, queue);
  await bridge.admitSend({
    text: "later",
    clientId: "c",
    commandId: "1",
    delivery: "queue",
    streaming: true,
  });
  session.isStreaming = false;
  session.prompt = async () => {
    throw new Error(
      "Agent is already processing. Specify streamingBehavior ('steer' or 'followUp') to queue the message.",
    );
  };
  await assert.rejects(() => bridge.drainNext(), /already processing/);
  assert.equal(queue.snapshot().items[0]?.text, "later");
});

test("extension ui request/response and empty custom registry", async () => {
  const ui = new ExtensionUiHost(new PluginViewRegistry());
  const select = ui.handle({
    type: "extension_ui_request",
    id: "q1",
    method: "select",
    title: "Pick",
    options: ["A", "B"],
  });
  assert.equal(select.pending.length, 1);
  const selectPayload = select.pending[0]?.payload;
  assert.equal(selectPayload?.kind, "userInput");
  if (selectPayload?.kind === "userInput") {
    assert.equal(selectPayload.questions?.[0]?.options[0]?.value, "A");
    assert.equal(selectPayload.questions?.[0]?.options[1]?.label, "B");
    assert.equal(selectPayload.questions?.[0]?.question, "Pick");
  }
  const waiting = ui.wait("q1");
  assert.equal(ui.respond({ id: "q1", value: "A" }), true);
  assert.equal((await waiting).id, "q1");
  const confirm = ui.handle({
    type: "extension_ui_request",
    id: "q2",
    method: "confirm",
    title: "Go?",
  });
  assert.equal(confirm.pending[0]?.payload.kind, "userInput");
  const confirmWait = ui.wait("q2");
  assert.equal(ui.respond({ id: "q2", confirmed: true }), true);
  assert.equal((await confirmWait).id, "q2");
  const custom = ui.handle({
    type: "extension_ui_request",
    id: "c1",
    method: "custom",
    pluginId: "unknown",
  });
  assert.equal(custom.widgets[0]?.lines[0], "(unsupported plugin view)");
});

test("structured ask keeps the question apart from option previews", async () => {
  const ui = new ExtensionUiHost();
  const extensionUi = createHostExtensionUi(ui, (event) => {
    ui.handle(event);
  }) as ReturnType<typeof createHostExtensionUi> & {
    ask: (
      questions: Array<{
        question: string;
        header?: string;
        options: Array<{ label: string; description?: string; preview?: string }>;
      }>,
    ) => Promise<
      Array<{ question: string; answer: string; preview?: string; custom: boolean }> | undefined
    >;
  };
  const pending = extensionUi.ask([
    {
      question: "固定出口怎么做？",
      header: "出口",
      options: [
        { label: "多协议", description: "工作量大", preview: "curl socks" },
        { label: "只管理", description: "只改入口", preview: "POST /api" },
      ],
    },
  ]);
  const payload = ui.snapshot().pending[0]?.payload;
  assert.equal(payload?.kind, "userInput");
  if (payload?.kind === "userInput") {
    assert.equal(payload.questions?.[0]?.question, "固定出口怎么做？");
    assert.equal(payload.questions?.[0]?.header, "出口");
    assert.equal(payload.questions?.[0]?.options[0]?.label, "多协议");
    assert.equal(payload.questions?.[0]?.options[0]?.description, "工作量大");
    assert.equal(payload.questions?.[0]?.options[0]?.preview, "curl socks");
    assert.equal(payload.questions?.[0]?.options[0]?.value, "多协议");
    assert.equal(payload.prompt.includes("curl"), false);
    assert.equal(payload.prompt.includes("preview"), false);
  }
  const id = ui.snapshot().pending[0]?.interactionId ?? "";
  assert.equal(
    ui.respond({
      id,
      content: { answer_0: "多协议", answers: { "固定出口怎么做？": "多协议" } },
    }),
    true,
  );
  const answers = await pending;
  assert.equal(answers?.[0]?.answer, "多协议");
  assert.equal(answers?.[0]?.preview, "curl socks");
  assert.equal(answers?.[0]?.custom, false);
});

type TestAskUi = {
  ask: (
    questions: Array<{ question: string; options: Array<{ label: string }> }>,
  ) => Promise<Array<{ answer: string }> | undefined>;
};

function askOnce(ui: TestAskUi) {
  return ui.ask([{ question: "继续吗？", options: [{ label: "是" }, { label: "否" }] }]);
}

test("stopping a normal turn does not swallow later questions", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-host-"));
  const pi = new FakePiSession("s");
  const registry = new HostSessionRegistry({
    storageRoot: root,
    nativeSessionsRoot: join(root, "pi-sessions"),
    createSession: async () => pi,
  });
  const session = await registry.create({ workspacePath: root });
  await session.abort();
  const ui = pi.boundUi as TestAskUi;
  const pending = askOnce(ui);
  const interaction = session.ui.snapshot().pending[0];
  assert.equal(interaction?.payload.kind, "userInput");
  if (interaction?.payload.kind !== "userInput") throw new Error("expected a question");
  assert.equal(interaction.payload.toolName, "AskUserQuestion");
  session.ui.respond({ id: interaction.interactionId, content: { answer_0: "是" } });
  assert.equal((await pending)?.[0]?.answer, "是");
  await rm(root, { recursive: true, force: true });
});

test("a dismissed extension command stops swallowing questions after it ends", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-host-"));
  const pi = new FakePiSession("s");
  pi.slashCommands = [
    { name: "prompt", description: "", inputHint: "/prompt", source: "extension" },
  ];
  const registry = new HostSessionRegistry({
    storageRoot: root,
    nativeSessionsRoot: join(root, "pi-sessions"),
    createSession: async () => pi,
  });
  const session = await registry.create({ workspacePath: root });
  const ui = pi.boundUi as TestAskUi;
  let firstPending = 0;
  let firstResult: unknown = "unset";
  let secondResult: unknown = "unset";
  let commandFinished!: () => void;
  const finished = new Promise<void>((resolve) => {
    commandFinished = resolve;
  });

  // 扩展命令内的第一次提问被关掉后，这条命令剩下的提问仍作废。
  pi.prompt = async () => {
    const first = askOnce(ui);
    firstPending = session.ui.snapshot().pending.length;
    const id = session.ui.snapshot().pending[0]?.interactionId ?? "";
    session.ui.respond({ id, cancelled: true });
    firstResult = await first;
    secondResult = await askOnce(ui);
    commandFinished();
    return "handled";
  };
  await session.bridge.admitSend({
    text: "/prompt once",
    clientId: "c",
    commandId: "1",
    delivery: "startNow",
    streaming: false,
  });
  await finished;
  // 让 run 的 finally 跑完，不等固定时长。
  for (let i = 0; i < 50 && session.projector.getSnapshot().extensionCommandActive; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(firstPending, 1);
  assert.equal(firstResult, undefined);
  assert.equal(secondResult, undefined);

  // 命令结束后作废状态要清掉，后面的工具提问重新弹出来。
  const after = askOnce(ui);
  assert.equal(session.ui.snapshot().pending.length, 1);
  const interaction = session.ui.snapshot().pending[0];
  if (interaction?.payload.kind !== "userInput") throw new Error("expected a question");
  session.ui.respond({ id: interaction.interactionId, content: { answer_0: "是" } });
  assert.equal((await after)?.[0]?.answer, "是");
  await rm(root, { recursive: true, force: true });
});

test("a late cancellation does not dismiss a later extension command", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-host-"));
  const pi = new FakePiSession("s");
  pi.slashCommands = [
    { name: "prompt", description: "", inputHint: "/prompt", source: "extension" },
  ];
  const registry = new HostSessionRegistry({
    storageRoot: root,
    nativeSessionsRoot: join(root, "pi-sessions"),
    createSession: async () => pi,
  });
  const session = await registry.create({ workspacePath: root });
  const ui = pi.boundUi as TestAskUi;
  const staleQuestion = askOnce(ui);
  const oldInteractionId = session.ui.snapshot().pending[0]?.interactionId ?? "";
  session.ui.respond({ id: oldInteractionId, cancelled: true });
  await staleQuestion;

  let commandStarted!: () => void;
  let continueCommand!: () => void;
  let questionReady!: () => void;
  let commandFinished!: () => void;
  const started = new Promise<void>((resolve) => {
    commandStarted = resolve;
  });
  const commandGate = new Promise<void>((resolve) => {
    continueCommand = resolve;
  });
  const ready = new Promise<void>((resolve) => {
    questionReady = resolve;
  });
  const finished = new Promise<void>((resolve) => {
    commandFinished = resolve;
  });
  let answer: unknown;

  pi.prompt = async () => {
    commandStarted();
    await commandGate;
    const pending = askOnce(ui);
    questionReady();
    answer = await pending;
    commandFinished();
    return "handled";
  };
  await session.bridge.admitSend({
    text: "/prompt second",
    clientId: "c",
    commandId: "2",
    delivery: "startNow",
    streaming: false,
  });
  await started;
  assert.equal(session.ui.respond({ id: oldInteractionId, cancelled: true }), false);
  continueCommand();
  await ready;
  const current = session.ui.snapshot().pending[0];
  if (current?.payload.kind !== "userInput") throw new Error("expected a question");
  session.ui.respond({
    id: current.interactionId,
    content: { answer_0: "still active" },
  });
  await finished;
  assert.deepEqual(answer, [
    { answer: "still active", custom: true, question: "继续吗？" },
  ]);
  await rm(root, { recursive: true, force: true });
});

test("stopping inside an extension command cancels its remaining questions only", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-host-"));
  const pi = new FakePiSession("s");
  pi.slashCommands = [
    { name: "prompt", description: "", inputHint: "/prompt", source: "extension" },
  ];
  const registry = new HostSessionRegistry({
    storageRoot: root,
    nativeSessionsRoot: join(root, "pi-sessions"),
    createSession: async () => pi,
  });
  const session = await registry.create({ workspacePath: root });
  const ui = pi.boundUi as TestAskUi;
  let firstResult: unknown = "unset";
  let secondResult: unknown = "unset";
  let commandFinished!: () => void;
  const finished = new Promise<void>((resolve) => {
    commandFinished = resolve;
  });

  pi.prompt = async () => {
    const first = askOnce(ui);
    await session.abort();
    firstResult = await first;
    secondResult = await askOnce(ui);
    commandFinished();
    return "handled";
  };
  await session.bridge.admitSend({
    text: "/prompt once",
    clientId: "c",
    commandId: "1",
    delivery: "startNow",
    streaming: false,
  });
  await finished;
  for (let i = 0; i < 50 && session.projector.getSnapshot().extensionCommandActive; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(firstResult, undefined);
  assert.equal(secondResult, undefined);

  // 停止只作废命令里的提问；命令结束后普通轮次的提问仍要弹。
  const after = askOnce(ui);
  assert.equal(session.ui.snapshot().pending.length, 1);
  const interaction = session.ui.snapshot().pending[0];
  if (interaction?.payload.kind !== "userInput") throw new Error("expected a question");
  session.ui.respond({ id: interaction.interactionId, content: { answer_0: "是" } });
  assert.equal((await after)?.[0]?.answer, "是");
  await rm(root, { recursive: true, force: true });
});

test("host extension theme is plain text so plan progress can be listed", () => {
  const ui = new ExtensionUiHost();
  const extensionUi = createHostExtensionUi(ui, (event) => {
    ui.handle(event);
  });
  extensionUi.setStatus("plannotator", extensionUi.theme.fg("warning", "⏸ plan"));
  extensionUi.setWidget("plannotator-progress", [
    extensionUi.theme.fg("success", "☑ ") +
      extensionUi.theme.fg("muted", extensionUi.theme.strikethrough("done")),
    `${extensionUi.theme.fg("muted", "☐ ")}next`,
  ]);
  const snap = ui.snapshot();
  assert.equal(snap.statuses[0]?.text, "⏸ plan");
  assert.deepEqual(snap.widgets[0]?.lines, ["☑ done", "☐ next"]);
});

test("full access skips confirms but still shows questions", async () => {
  const ui = new ExtensionUiHost();
  ui.autoConfirm = true;
  const select = ui.handle({
    type: "extension_ui_request",
    id: "q1",
    method: "select",
    title: "Pick",
    options: ["A", "B"],
  });
  assert.equal(select.pending.length, 1);
  const confirmWait = ui.wait("q2");
  const confirm = ui.handle({
    type: "extension_ui_request",
    id: "q2",
    method: "confirm",
    title: "Go?",
  });
  assert.equal(confirm.pending.length, 1);
  assert.equal(confirm.pending[0]?.interactionId, "q1");
  assert.deepEqual(await confirmWait, { id: "q2", confirmed: true });
});

test("extension ui drops responses that arrive after cancellation", async () => {
  const ui = new ExtensionUiHost();
  const id = "cancelled-ask";
  const waiting = ui.wait(id);
  ui.handle({
    type: "extension_ui_request",
    id,
    method: "ask",
    questions: [{ header: "Pick", options: [{ label: "A" }], question: "Choose" }],
  });
  assert.equal(ui.cancel(id), true);
  assert.deepEqual(await waiting, { id, cancelled: true });
  assert.equal(ui.respond({ id, value: "stale" }), false);

  const next = ui.wait(id);
  assert.equal(ui.respond({ id, value: "fresh" }), true);
  assert.deepEqual(await next, { id, value: "fresh" });
});

test("tool permission ask projects PermissionDialog payload", async () => {
  const ui = new ExtensionUiHost();
  const waiting = ui.wait("perm:1");
  const next = ui.askPermission({
    id: "perm:1",
    toolName: "Bash",
    summary: "Tool has side effects and requires approval",
    detail: { command: "Start-Sleep -Seconds 1" },
  });
  assert.equal(next.pending[0]?.kind, "permission");
  assert.equal(next.pending[0]?.payload.kind, "permission");
  if (next.pending[0]?.payload.kind !== "permission") throw new Error("expected permission");
  assert.equal(next.pending[0].payload.toolName, "Bash");
  assert.deepEqual(
    next.pending[0].payload.options.map((option) => option.optionId),
    ["allowOnce", "allowAlways", "deny"],
  );
  assert.equal(ui.respond({ id: "perm:1", value: "allowAlways" }), true);
  assert.equal((await waiting).id, "perm:1");
});

test("switching the session to full access allows the waiting tool", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-host-"));
  const registry = new HostSessionRegistry({
    storageRoot: root,
    nativeSessionsRoot: join(root, "pi-sessions"),
    createSession: async (input) => new FakePiSession(input.sessionId, input.sessionFile),
  });
  const session = await registry.create({ workspacePath: root });
  const pending = session.requestConfirm("Bash", "run");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(session.ui.snapshot().pending.length, 1);
  session.setCollaborationMode("yolo");
  assert.equal(await pending, true);
  assert.equal(session.ui.snapshot().pending.length, 0);
  assert.equal(session.projector.getSnapshot().config.mode, "yolo");
  assert.equal(session.ui.autoConfirm, true);
  session.setCollaborationMode("build");
  assert.equal(session.ui.autoConfirm, false);
  assert.equal(session.projector.getSnapshot().config.mode, "build");
  await rm(root, { recursive: true, force: true });
});

test("gateTool denies", async () => {
  await assert.rejects(() => gateTool(async () => "deny", "bash", {}), /permission denied/);
  await gateTool(async () => "allow", "read", {});
});

test("a running branch summary blocks another branch on the same session", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-host-"));
  const registry = new HostSessionRegistry({
    storageRoot: root,
    nativeSessionsRoot: join(root, "pi-sessions"),
    createSession: async (input) => new FakePiSession(input.sessionId, input.sessionFile),
  });
  const parent = await registry.create({ workspacePath: root });
  parent.publishCustomTitle("原题");
  parent.noteBranchSummary(true);
  assert.equal(
    parent.projector
      .getSnapshot()
      .rows.window.some(
        (row) =>
          row.kind === "timelineMarker" &&
          row.marker.type === "branchSummary" &&
          row.marker.status === "running",
      ),
    true,
  );
  await assert.rejects(registry.fork(parent.sessionId, "a1"), (error: unknown) => {
    assert.equal((error as { reasonCode?: string }).reasonCode, "guard.sessionTreeBusy");
    return true;
  });
  await assert.rejects(
    registry.resumeIntoNewSession(parent.sessionId, { entryId: "u1", summarize: true }),
    (error: unknown) => {
      assert.equal((error as { reasonCode?: string }).reasonCode, "guard.sessionTreeBusy");
      return true;
    },
  );
  assert.throws(
    () => parent.deleteSessionBranch("side"),
    (error: unknown) => {
      assert.equal((error as { reasonCode?: string }).reasonCode, "guard.sessionTreeBusy");
      return true;
    },
  );
  parent.noteBranchSummary(false);
  assert.equal(
    parent.projector
      .getSnapshot()
      .rows.window.some(
        (row) =>
          row.kind === "timelineMarker" &&
          row.marker.type === "branchSummary" &&
          row.marker.status === "running",
      ),
    false,
  );
  const child = await registry.fork(parent.sessionId, "a1");
  assert.notEqual(child.sessionId, parent.sessionId);
  assert.equal(child.projector.getSnapshot().meta.title, "分支-原题");
  await rm(root, { recursive: true, force: true });
});

test("the first new task on a forked branch replaces the placeholder title", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-host-"));
  const fakes = new Map<string, FakePiSession>();
  const branchId = "branched-title";
  const branchFile = join(root, "branch.jsonl");
  // 分支文件的 jsonl 带着父会话到分叉点之前的那一条，分叉后只多一条新任务。
  await writeFile(
    branchFile,
    [
      `{"type":"session","id":"${branchId}","timestamp":"2026-01-02T03:04:05.000Z","cwd":"/work"}`,
      '{"type":"message","id":"u0","timestamp":"2026-01-02T03:04:06.000Z","message":{"role":"user","content":[{"type":"text","text":"父会话任务"}]}}',
      '{"type":"message","id":"a0","timestamp":"2026-01-02T03:04:07.000Z","message":{"role":"assistant","content":[{"type":"text","text":"父会话回答"}]}}',
    ].join("\n"),
  );
  const registry = new HostSessionRegistry({
    storageRoot: root,
    nativeSessionsRoot: join(root, "pi-sessions"),
    createSession: async (input) => {
      const fake = new FakePiSession(input.sessionId, input.sessionFile);
      fake.branchFrom = () => ({ sessionId: branchId, sessionFile: branchFile });
      fakes.set(input.sessionId, fake);
      return fake;
    },
    completeTitlePrompt: async () => "移动端适配改造",
    readTitleSummarySettings: async () => ({ enabled: true }),
  });
  const parent = await registry.create({ workspacePath: root });
  parent.publishCustomTitle("原题");
  parent.projector.apply({ type: "message_start", message: { role: "user", content: "父会话任务" } });
  const child = await registry.fork(parent.sessionId, "a1");
  assert.equal(child.projector.getSnapshot().meta.title, "分支-原题");
  assert.deepEqual(child.forkTitlePlaceholder(), {
    placeholder: "分支-原题",
    userCountBeforeFork: 1,
  });
  child.projector.setConfig({ provider: "lens", model: "glm" });
  const branch = fakes.get(branchId);
  assert.ok(branch);
  branch.emit({ type: "message_start", message: { role: "user", content: "改成做移动端适配" } });
  branch.emit({ type: "message_start", message: { role: "assistant" } });
  branch.emit({
    type: "message_end",
    message: { role: "assistant", content: [{ type: "text", text: "先看断点" }] },
  });
  branch.emit({ type: "agent_end" });
  await waitFor(() => child.projector.getSnapshot().meta.title === "分支-移动端适配改造");
  assert.equal(child.projector.getSnapshot().meta.titleSource, "custom");
  assert.equal(child.forkTitlePlaceholder(), undefined);
  assert.equal(branch.sessionName, "分支-移动端适配改造");
  // 父会话的标题不能被分支的总结改掉。
  assert.equal(parent.projector.getSnapshot().meta.title, "原题");
  await rm(root, { recursive: true, force: true });
});

test("renaming a forked branch keeps the auto title away", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-host-"));
  const fakes = new Map<string, FakePiSession>();
  const branchId = "branched-renamed";
  let completed = false;
  const registry = new HostSessionRegistry({
    storageRoot: root,
    nativeSessionsRoot: join(root, "pi-sessions"),
    createSession: async (input) => {
      const fake = new FakePiSession(input.sessionId, input.sessionFile);
      fake.branchFrom = () => ({ sessionId: branchId, sessionFile: join(root, "branch.jsonl") });
      fakes.set(input.sessionId, fake);
      return fake;
    },
    completeTitlePrompt: async () => {
      completed = true;
      return "不该用这个";
    },
    readTitleSummarySettings: async () => ({ enabled: true }),
  });
  const parent = await registry.create({ workspacePath: root });
  parent.publishCustomTitle("原题");
  const child = await registry.fork(parent.sessionId, "a1");
  child.publishCustomTitle("我自己起的名字");
  assert.equal(child.forkTitlePlaceholder(), undefined);
  child.projector.setConfig({ provider: "lens", model: "glm" });
  const branch = fakes.get(branchId);
  assert.ok(branch);
  branch.emit({ type: "message_start", message: { role: "user", content: "改成做移动端适配" } });
  branch.emit({ type: "agent_end" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(completed, false);
  assert.equal(child.projector.getSnapshot().meta.title, "我自己起的名字");
  await rm(root, { recursive: true, force: true });
});

async function waitFor(ready: () => boolean): Promise<void> {
  for (let i = 0; i < 40; i += 1) {
    if (ready()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.fail("timed out");
}

test("a rename wins over a branch title summary that is still in flight", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-host-"));
  const fakes = new Map<string, FakePiSession>();
  const branchId = "branched-race";
  let started = false;
  let release: () => void = () => undefined;
  const inFlight = new Promise<void>((resolve) => {
    release = resolve;
  });
  const registry = new HostSessionRegistry({
    storageRoot: root,
    nativeSessionsRoot: join(root, "pi-sessions"),
    createSession: async (input) => {
      const fake = new FakePiSession(input.sessionId, input.sessionFile);
      fake.branchFrom = () => ({ sessionId: branchId, sessionFile: join(root, "race.jsonl") });
      fakes.set(input.sessionId, fake);
      return fake;
    },
    completeTitlePrompt: async () => {
      started = true;
      await inFlight;
      return "移动端适配改造";
    },
    readTitleSummarySettings: async () => ({ enabled: true }),
  });
  const parent = await registry.create({ workspacePath: root });
  parent.publishCustomTitle("原题");
  const child = await registry.fork(parent.sessionId, "a1");
  child.projector.setConfig({ provider: "lens", model: "glm" });
  const branch = fakes.get(branchId);
  assert.ok(branch);
  branch.emit({ type: "message_start", message: { role: "user", content: "改成做移动端适配" } });
  branch.emit({ type: "agent_end" });
  await waitFor(() => started);
  child.publishCustomTitle("我自己起的名字");
  release();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(child.projector.getSnapshot().meta.title, "我自己起的名字");
  assert.equal(branch.sessionName, "我自己起的名字");
  await rm(root, { recursive: true, force: true });
});

test("continue-from-here measures the branch baseline after the navigation", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-host-"));
  const fakes = new Map<string, FakePiSession>();
  const childFile = join(root, "child-1.jsonl");
  // 分支 jsonl 带着父会话到当前叶子的两条用户消息，但用户点的是第一条。
  await writeFile(
    childFile,
    [
      '{"type":"session","id":"child-1","timestamp":"2026-01-02T03:04:05.000Z","cwd":"/work"}',
      '{"type":"message","id":"u1","timestamp":"2026-01-02T03:04:06.000Z","message":{"role":"user","content":[{"type":"text","text":"第一件任务"}]}}',
      '{"type":"message","id":"a1","timestamp":"2026-01-02T03:04:07.000Z","message":{"role":"assistant","content":[{"type":"text","text":"好"}]}}',
      '{"type":"message","id":"u2","timestamp":"2026-01-02T03:04:08.000Z","message":{"role":"user","content":[{"type":"text","text":"第二件任务"}]}}',
    ].join("\n"),
  );
  const registry = new HostSessionRegistry({
    storageRoot: root,
    nativeSessionsRoot: join(root, "pi-sessions"),
    createSession: async (input) => {
      const fake = new FakePiSession(input.sessionId, input.sessionFile);
      if (fakes.size === 0) {
        fake.tree = [
          {
            id: "leaf",
            parentId: null,
            role: "assistant",
            preview: "好",
            depth: 0,
            active: true,
            leaf: true,
          },
        ];
        fake.branchFrom = () => ({ sessionId: "child-1", sessionFile: childFile });
      } else {
        fake.contextEventsList = [
          { type: "message_start", message: { role: "user", id: "u1", content: "第一件任务" } },
        ];
      }
      fakes.set(input.sessionId, fake);
      return fake;
    },
    completeTitlePrompt: async () => "新任务标题",
    readTitleSummarySettings: async () => ({ enabled: true }),
  });
  const parent = await registry.create({ workspacePath: root });
  parent.publishCustomTitle("原题");
  const created = await registry.resumeIntoNewSession(parent.sessionId, {
    entryId: "u1",
    role: "user",
    summarize: false,
  });
  assert.equal(created.cancelled, false);
  if (created.cancelled) throw new Error("expected a new session");
  // 导航到第一条之后只剩一条历史，基线要跟着裁完的历史走。
  assert.deepEqual(created.hosted.forkTitlePlaceholder(), {
    placeholder: "分支-原题",
    userCountBeforeFork: 1,
  });
  created.hosted.projector.setConfig({ provider: "lens", model: "glm" });
  const branch = fakes.get("child-1");
  assert.ok(branch);
  branch.emit({ type: "message_start", message: { role: "user", content: "分叉后的新任务" } });
  branch.emit({ type: "agent_end" });
  await waitFor(() => created.hosted.projector.getSnapshot().meta.title === "分支-新任务标题");
  await rm(root, { recursive: true, force: true });
});

test("live assistant row adopts the persisted tree entry id", () => {
  const projector = new PiToV4Projector("s", "e");
  projector.apply({ type: "agent_start" });
  projector.apply({ type: "message_start", message: { role: "user", content: "hi" } });
  projector.apply({ type: "message_start", message: { role: "assistant" } });
  projector.apply({
    type: "message_update",
    assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "yo" },
  });
  projector.apply({
    type: "message_end",
    message: { role: "assistant", content: [{ type: "text", text: "yo" }] },
  });
  const before = projector.getSnapshot().rows.window.find((row) => row.kind === "assistantText");
  assert.equal(before?.entityId?.startsWith("row:"), true);
  projector.bindPersistedEntry("entry-a");
  const after = projector.getSnapshot().rows.window.find((row) => row.kind === "assistantText");
  assert.equal(after && after.kind === "assistantText" ? after.entityId : "", "entry-a");
  assert.equal(after && after.kind === "assistantText" ? after.text : "", "yo");
});

test("navigateTree truncates and fork copies jsonl", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-host-"));
  const registry = new HostSessionRegistry({
    storageRoot: root,
    nativeSessionsRoot: join(root, "pi-sessions"),
    createSession: async (input) => new FakePiSession(input.sessionId, input.sessionFile),
  });
  const parent = await registry.create({ workspacePath: root });
  parent.projector.apply({ type: "agent_start" });
  parent.projector.apply({
    type: "message_start",
    message: { role: "user", id: "u1", content: "hi" },
  });
  parent.projector.apply({
    type: "message_start",
    message: { role: "assistant", id: "a1" },
  });
  parent.projector.apply({
    type: "message_update",
    assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "yo" },
  });
  parent.projector.apply({ type: "agent_end" });
  parent.projector.apply({ type: "agent_start" });
  parent.projector.apply({
    type: "message_start",
    message: { role: "user", id: "u2", content: "later" },
  });
  parent.projector.apply({
    type: "message_start",
    message: { role: "assistant", id: "a2" },
  });
  parent.projector.apply({
    type: "message_update",
    assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "again" },
  });
  parent.projector.apply({ type: "agent_settled" });
  const assistants = parent.projector
    .getSnapshot()
    .rows.window.filter((row) => row.kind === "assistantText");
  assert.equal(assistants.length, 2);
  assert.equal(
    assistants.every((row) => row.kind === "assistantText" && row.actions?.canFork === true),
    true,
  );
  assert.equal(
    assistants[0] && assistants[0].kind === "assistantText"
      ? assistants[0].actions?.canRetry === true
      : true,
    false,
  );
  const assistant = assistants[1];
  assert.equal(
    assistant && assistant.kind === "assistantText" ? assistant.actions?.canRetry : false,
    true,
  );
  const userRows = parent.projector
    .getSnapshot()
    .rows.window.filter((row) => row.kind === "userInput");
  assert.equal(userRows.length, 2);
  assert.equal(
    userRows.every((row) => row.kind === "userInput" && row.actions?.canEdit === true),
    true,
  );
  parent.projector.setFeedback(assistant?.entityId ?? "", "like");
  const liked = parent.projector
    .getSnapshot()
    .rows.window.find((row) => row.entityId === assistant?.entityId);
  assert.equal(liked && liked.kind === "assistantText" ? liked.feedback : undefined, "like");
  const child = await registry.fork(parent.sessionId, "a1");
  assert.ok(child.sessionId !== parent.sessionId);
  await parent.navigateTree("u1");
  assert.equal(
    parent.projector.getSnapshot().rows.window.some((row) => row.kind === "userInput"),
    false,
  );
  await rm(root, { recursive: true, force: true });
});

test("summarized navigate reloads the branch summary and cancel keeps the leaf", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-host-"));
  const fakes = new Map<string, FakePiSession>();
  const registry = new HostSessionRegistry({
    storageRoot: root,
    nativeSessionsRoot: join(root, "pi-sessions"),
    createSession: async (input) => {
      const fake = new FakePiSession(input.sessionId, input.sessionFile);
      fakes.set(input.sessionId, fake);
      return fake;
    },
  });
  const parent = await registry.create({ workspacePath: root });
  const fake = fakes.get(parent.sessionId)!;
  parent.projector.apply({
    type: "message_start",
    message: { role: "user", id: "u1", content: "keep" },
  });
  parent.projector.apply({
    type: "message_start",
    message: { role: "user", id: "u2", content: "drop" },
  });
  fake.contextEventsList = [{ type: "branch_summary", summary: "dropped the rest" }];
  await parent.navigateTree("u2", { summarize: true, customInstructions: "keep the decision" });
  assert.deepEqual(fake.navigateOptions, {
    summarize: true,
    customInstructions: "keep the decision",
  });
  const marker = parent.projector
    .getSnapshot()
    .rows.window.find((row) => row.kind === "timelineMarker");
  assert.equal(
    marker && marker.kind === "timelineMarker" && marker.marker.type === "branchSummary"
      ? marker.marker.summary
      : "",
    "dropped the rest",
  );
  assert.equal(
    parent.projector.getSnapshot().rows.window.some((row) => row.kind === "userInput"),
    false,
  );
  parent.projector.apply({
    type: "message_start",
    message: { role: "user", id: "u3", content: "stay" },
  });
  fake.summaryAborted = true;
  const cancelled = await parent.navigateTree("u3", { summarize: true });
  assert.equal(cancelled?.cancelled, true);
  assert.equal(
    parent.projector
      .getSnapshot()
      .rows.window.some((row) => row.kind === "userInput" && row.text === "stay"),
    true,
  );
  assert.equal(
    parent.projector
      .getSnapshot()
      .rows.window.some(
        (row) =>
          row.kind === "timelineMarker" &&
          row.marker.type === "branchSummary" &&
          row.marker.status === "running",
      ),
    false,
  );
  await rm(root, { recursive: true, force: true });
});

test("resumeAt replays the live leaf and stop only cancels the summary", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-host-"));
  const fakes = new Map<string, FakePiSession>();
  const registry = new HostSessionRegistry({
    storageRoot: root,
    nativeSessionsRoot: join(root, "pi-sessions"),
    createSession: async (input) => {
      const fake = new FakePiSession(input.sessionId, input.sessionFile);
      fakes.set(input.sessionId, fake);
      return fake;
    },
  });
  const parent = await registry.create({ workspacePath: root });
  const fake = fakes.get(parent.sessionId)!;
  parent.projector.apply({
    type: "message_start",
    message: { role: "user", id: "u1", content: "old" },
  });
  fake.contextEventsList = [
    { type: "message_start", message: { role: "user", id: "kept", content: "kept" } },
  ];
  fake.editorText = "later";
  const resumed = await parent.resumeAt({
    entryId: "u2",
    role: "user",
    text: "later",
    summarize: false,
  });
  assert.equal(resumed.editorText, "later");
  assert.equal(resumed.cancelled, false);
  assert.deepEqual(
    parent.projector
      .getSnapshot()
      .rows.window.filter((row) => row.kind === "userInput")
      .map((row) => (row.kind === "userInput" ? row.text : "")),
    ["kept"],
  );

  parent.projector.apply({
    type: "message_start",
    message: { role: "user", id: "u9", content: "stay" },
  });
  fake.holdNavigate = true;
  fake.summaryAborted = false;
  fake.editorText = undefined;
  const pending = parent.resumeAt({ entryId: "a1", summarize: true });
  await new Promise((resolve) => setTimeout(resolve, 5));
  await parent.abort();
  const cancelled = await pending;
  assert.equal(cancelled.cancelled, true);
  assert.equal(fake.summaryAborted, true);
  assert.equal(fake.aborted, false);
  assert.equal(
    parent.projector
      .getSnapshot()
      .rows.window.some((row) => row.kind === "userInput" && row.text === "stay"),
    true,
  );
  assert.equal(parent.projector.getSnapshot().control.canStop, false);
  await rm(root, { recursive: true, force: true });
});

test("resumeIntoNewSession keeps the parent and cancels on its stop", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-host-"));
  const fakes = new Map<string, FakePiSession>();
  const registry = new HostSessionRegistry({
    storageRoot: root,
    nativeSessionsRoot: join(root, "pi-sessions"),
    createSession: async (input) => {
      const fake = new FakePiSession(input.sessionId, input.sessionFile);
      if (fakes.size === 0) {
        fake.tree = [
          {
            id: "leaf",
            parentId: null,
            role: "assistant",
            preview: "yo",
            depth: 0,
            active: true,
            leaf: true,
          },
        ];
        fake.branchFrom = () => ({
          sessionId: "child-1",
          sessionFile: join(root, "child-1.jsonl"),
        });
      }
      if (input.sessionId === "child-1" && !fakes.has("child-1")) fake.holdSummary = true;
      fakes.set(input.sessionId, fake);
      return fake;
    },
  });
  const parent = await registry.create({ workspacePath: root });
  const created = await registry.resumeIntoNewSession(parent.sessionId, {
    entryId: "u1",
    role: "user",
    text: "later",
    summarize: true,
  });
  assert.equal(created.cancelled, false);
  if (created.cancelled) throw new Error("expected the branch to open before the summary");
  assert.equal(parent.projector.getSnapshot().control.canStop, false);
  assert.equal(created.hosted.projector.getSnapshot().control.canStop, true);
  assert.equal(fakes.get(parent.sessionId)?.navigatedTo.length, 0);
  assert.deepEqual(fakes.get("child-1")?.navigatedTo, ["u1"]);
  assert.equal(fakes.get("child-1")?.summaryStarted, true);
  await created.hosted.abort();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(registry.get("child-1"), created.hosted);
  assert.equal(fakes.get("child-1")?.summaryAborted, true);
  assert.equal(created.hosted.projector.getSnapshot().control.canStop, false);
  await registry.delete("child-1");

  parent.projector.setConfig({ mode: "yolo" });
  parent.sessionAllows.add("bash");
  const again = await registry.resumeIntoNewSession(parent.sessionId, {
    entryId: "u1",
    summarize: false,
  });
  assert.equal(again.cancelled, false);
  if (again.cancelled) throw new Error("expected a new session");
  assert.equal(again.hosted.projector.getSnapshot().config.mode, "yolo");
  assert.equal(again.hosted.ui.autoConfirm, true);
  assert.equal(await again.hosted.requestConfirm("bash", "run"), true);
  assert.equal(again.hosted.ui.snapshot().pending.length, 0);
  assert.equal(again.sessionId, "child-1");
  assert.equal(again.editorText, undefined);
  assert.deepEqual(fakes.get("child-1")?.navigatedTo, ["u1"]);
  assert.equal(fakes.get(parent.sessionId)?.navigatedTo.length, 0);
  await rm(root, { recursive: true, force: true });
});

test("a finished branch summary stays on the new session", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-host-"));
  const fakes = new Map<string, FakePiSession>();
  const registry = new HostSessionRegistry({
    storageRoot: root,
    nativeSessionsRoot: join(root, "pi-sessions"),
    createSession: async (input) => {
      const fake = new FakePiSession(input.sessionId, input.sessionFile);
      if (fakes.size === 0) {
        fake.tree = [
          {
            id: "leaf",
            parentId: null,
            role: "assistant",
            preview: "yo",
            depth: 0,
            active: true,
            leaf: true,
          },
        ];
        fake.branchFrom = () => ({
          sessionId: "child-summary",
          sessionFile: join(root, "child-summary.jsonl"),
        });
      }
      fake.contextEventsList = [
        { type: "message_start", message: { role: "user", id: "kept", content: "kept" } },
      ];
      fakes.set(input.sessionId, fake);
      return fake;
    },
  });
  const parent = await registry.create({ workspacePath: root });
  const created = await registry.resumeIntoNewSession(parent.sessionId, {
    entryId: "u1",
    summarize: true,
  });
  if (created.cancelled) throw new Error("expected a new session");
  await new Promise((resolve) => setTimeout(resolve, 30));
  const marker = created.hosted.projector
    .getSnapshot()
    .rows.window.find(
      (row) => row.kind === "timelineMarker" && row.marker.type === "branchSummary",
    );
  assert.equal(
    marker && marker.kind === "timelineMarker" && marker.marker.type === "branchSummary"
      ? marker.marker.summary
      : "",
    "dropped the rest",
  );
  assert.equal(
    created.hosted.projector.getSnapshot().rows.window.some((row) => row.kind === "userInput"),
    true,
  );
  await rm(root, { recursive: true, force: true });
});

test("conversation fork keeps host extensions that spawn omits", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-host-"));
  const seen: Array<{ sessionId: string; parentSessionId?: string; omitHostExtensions?: boolean }> =
    [];
  const registry = new HostSessionRegistry({
    storageRoot: root,
    nativeSessionsRoot: join(root, "pi-sessions"),
    createSession: async (input) => {
      seen.push({
        sessionId: input.sessionId,
        parentSessionId: input.parentSessionId,
        omitHostExtensions: input.omitHostExtensions,
      });
      const fake = new FakePiSession(input.sessionId, input.sessionFile);
      fake.branchFrom = () => ({
        sessionId: "branched",
        sessionFile: join(root, "branched.jsonl"),
      });
      return fake;
    },
  });
  const parent = await registry.create({ workspacePath: root });
  const child = await registry.fork(parent.sessionId, "a1");
  const spawned = await registry.spawn(parent.sessionId);
  assert.equal(child.parentSessionId, parent.sessionId);
  assert.equal(child.sessionId, "branched");
  assert.equal(seen[1]?.parentSessionId, parent.sessionId);
  assert.equal(seen[1]?.omitHostExtensions, undefined);
  assert.equal(spawned.parentSessionId, parent.sessionId);
  assert.equal(seen[2]?.omitHostExtensions, true);
  await rm(root, { recursive: true, force: true });
});

test("registry spawn has workId; bypass does not", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-host-"));
  const fakes = new Map<string, FakePiSession>();
  const registry = new HostSessionRegistry({
    storageRoot: root,
    nativeSessionsRoot: join(root, "pi-sessions"),
    createSession: async (input) => {
      const fake = new FakePiSession(input.sessionId, input.sessionFile);
      fakes.set(input.sessionId, fake);
      return fake;
    },
  });
  const parent = await registry.create({ workspacePath: root });
  const child = await registry.spawn(parent.sessionId);
  assert.ok(child.workId);
  assert.equal(child.viaRegistry, true);
  const bypass = new FakePiSession("raw");
  assert.equal("workId" in bypass, false);
  await rm(root, { recursive: true, force: true });
});

test("list skips empty jsonl and hydrateHistory rebuilds rows", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-host-"));
  const registry = new HostSessionRegistry({
    storageRoot: root,
    nativeSessionsRoot: join(root, "pi-sessions"),
    createSession: async (input) => new FakePiSession(input.sessionId, input.sessionFile),
  });
  const empty = await registry.create({ workspacePath: root, sessionId: "sess_empty" });
  assert.equal(empty.sessionFile.startsWith(join(root, "pi-sessions")), true);
  const dir = join(root, "pi-host-sessions", Buffer.from(root).toString("base64url"));
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, "2026-01-02T03-04-05_01fork.jsonl"),
    [
      '{"type":"session","id":"01fork","timestamp":"2026-01-02T03:04:05.000Z","cwd":"/work"}',
      '{"type":"message","id":"u1","timestamp":"2026-01-02T03:04:06.000Z","message":{"role":"user","content":[{"type":"text","text":"forked"}]}}',
    ].join("\n"),
  );
  await writeFile(
    join(dir, "sess_chat.jsonl"),
    [
      '{"type":"session","timestamp":"2026-01-02T03:04:05.000Z","cwd":"C:\\work"}',
      '{"type":"message","id":"u1","timestamp":"2026-01-02T03:04:06.000Z","message":{"role":"user","content":[{"type":"text","text":"hello pi"}]}}',
      '{"type":"message","id":"a1","timestamp":"2026-01-02T03:04:07.000Z","message":{"role":"assistant","content":[{"type":"text","text":"hi"}]}}',
    ].join("\n"),
  );
  const listed = await registry.list(root);
  assert.equal(
    listed.some((item) => item.sessionId === empty.sessionId),
    false,
  );
  assert.equal(listed.map((item) => item.sessionId).join(","), "01fork,sess_chat");
  assert.equal(listed.find((item) => item.sessionId === "sess_chat")?.title, "hello pi");
  const found = await registry.find("sess_chat");
  assert.equal(found?.sessionId, "sess_chat");
  const opened = await registry.create({ workspacePath: root, sessionId: "sess_chat" });
  const kinds = opened.projector.getSnapshot().rows.window.map((row) => row.kind);
  assert.ok(kinds.includes("userInput"));
  assert.ok(kinds.includes("assistantText"));
  opened.onDeltas(() => undefined);
  const redrawn: Array<{ op: string; kind?: string }> = [];
  opened.onDeltas((deltas) => {
    for (const delta of deltas) {
      redrawn.push({
        op: delta.op,
        ...(delta.op === "row.appended" ? { kind: delta.row.kind } : {}),
      });
    }
  });
  opened.reloadHistory(await readFile(opened.sessionFile, "utf8"));
  assert.ok(redrawn.some((delta) => delta.op === "row.appended" && delta.kind === "userInput"));
  opened.dispose();
  assert.equal(registry.get("sess_chat"), undefined);
  await writeFile(
    opened.sessionFile,
    `${await readFile(opened.sessionFile, "utf8")}\n{"type":"message","id":"u2","timestamp":"2026-01-02T03:04:08.000Z","message":{"role":"user","content":[{"type":"text","text":"later"}]}}`,
  );
  const reopened = await registry.create({ workspacePath: root, sessionId: "sess_chat" });
  assert.notEqual(reopened, opened);
  const texts = reopened.projector
    .getSnapshot()
    .rows.window.filter((row) => row.kind === "userInput")
    .map((row) => ("text" in row ? row.text : ""));
  assert.deepEqual(texts, ["hello pi", "later"]);
  await rm(root, { recursive: true, force: true });
});

test("list and resume native Pi jsonl by header id", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-host-"));
  const nativeRoot = join(root, "pi-sessions");
  const cwd = join(root, "proj");
  await mkdir(cwd, { recursive: true });
  const registry = new HostSessionRegistry({
    storageRoot: root,
    nativeSessionsRoot: nativeRoot,
    createSession: async (input) => new FakePiSession(input.sessionId, input.sessionFile),
  });
  const resolved = resolve(cwd);
  const safePath = `--${resolved.replace(/^[\\/]/u, "").replace(/[\\/:]/gu, "-")}--`;
  const dir = join(nativeRoot, safePath);
  await mkdir(dir, { recursive: true });
  const sessionFile = join(dir, "2026-01-02T03-04-05_01native.jsonl");
  await writeFile(
    sessionFile,
    [
      `{"type":"session","id":"01native","timestamp":"2026-01-02T03:04:05.000Z","cwd":${JSON.stringify(cwd)}}`,
      '{"type":"message","id":"u1","timestamp":"2026-01-02T03:04:06.000Z","message":{"role":"user","content":[{"type":"text","text":"from pi tui"}]}}',
    ].join("\n"),
  );
  const listed = await registry.list(cwd);
  assert.equal(listed.length, 1);
  assert.equal(listed[0]?.sessionId, "01native");
  assert.equal(listed[0]?.title, "from pi tui");
  const found = await registry.find("01native");
  assert.equal(found?.sessionFile, sessionFile);
  const opened = await registry.create({ workspacePath: cwd, sessionId: "01native" });
  assert.equal(opened.sessionFile, sessionFile);
  await rm(root, { recursive: true, force: true });
});

test("picode subagent jsonl stays out of the session list but is identifiable", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-host-"));
  const nativeRoot = join(root, "pi-sessions");
  const cwd = join(root, "proj");
  await mkdir(cwd, { recursive: true });
  const registry = new HostSessionRegistry({
    storageRoot: root,
    nativeSessionsRoot: nativeRoot,
    createSession: async (input) => new FakePiSession(input.sessionId, input.sessionFile),
  });
  const resolved = resolve(cwd);
  const safePath = `--${resolved.replace(/^[\\/]/u, "").replace(/[\\/:]/gu, "-")}--`;
  const dir = join(nativeRoot, safePath);
  const parentFile = join(dir, "2026-01-02T03-04-05Z_sess_parent.jsonl");
  await mkdir(join(dir, "2026-01-02T03-04-05Z_sess_parent", "picode-subagent"), {
    recursive: true,
  });
  await writeFile(
    parentFile,
    [
      '{"type":"session","id":"sess_parent","timestamp":"2026-01-02T03:04:05.000Z","cwd":"/work"}',
      '{"type":"message","id":"u1","timestamp":"2026-01-02T03:04:06.000Z","message":{"role":"user","content":[{"type":"text","text":"review"}]}}',
    ].join("\n"),
  );
  await writeFile(
    join(
      dir,
      "2026-01-02T03-04-05Z_sess_parent",
      "picode-subagent",
      "2026-01-02T03-04-06Z_01child.jsonl",
    ),
    [
      '{"type":"session","id":"01child","timestamp":"2026-01-02T03:04:06.000Z","cwd":"/work"}',
      '{"type":"message","id":"u1","timestamp":"2026-01-02T03:04:07.000Z","message":{"role":"user","content":[{"type":"text","text":"Repo: hidden"}]}}',
    ].join("\n"),
  );
  const listed = await registry.list(cwd);
  assert.deepEqual(
    listed.map((item) => item.sessionId),
    ["sess_parent"],
  );
  const hidden = await registry.listPicodeSubagentSessionIds(cwd);
  assert.equal(hidden.has("01child"), true);
  assert.equal(hidden.has("sess_parent"), false);
  await rm(root, { recursive: true, force: true });
});

test("ssh sessions stay under the remote identity and still list the old drive-letter dir", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-host-"));
  const nativeRoot = join(root, "pi-sessions");
  const identity = "remote:ssh:example:22:root:/root/proxy-sticky";
  const registry = new HostSessionRegistry({
    storageRoot: root,
    nativeSessionsRoot: nativeRoot,
    createSession: async (input) => new FakePiSession(input.sessionId, input.sessionFile),
  });
  const created = await registry.create({
    workspaceIdentity: identity,
    workspacePath: "/root/proxy-sticky",
    sessionId: "sess_ssh",
  });
  assert.match(created.sessionFile, /remote-ssh-example-22-root--root-proxy-sticky/);
  await writeFile(
    created.sessionFile,
    [
      '{"type":"session","id":"sess_ssh","timestamp":"2026-01-02T03:04:05.000Z","cwd":"/root/proxy-sticky"}',
      '{"type":"message","id":"u1","timestamp":"2026-01-02T03:04:06.000Z","message":{"role":"user","content":[{"type":"text","text":"remote hi"}]}}',
    ].join("\n"),
  );
  const resolved = resolve("/root/proxy-sticky");
  const legacyDir = join(
    nativeRoot,
    `--${resolved.replace(/^[\\/]/u, "").replace(/[\\/:]/gu, "-")}--`,
  );
  await mkdir(legacyDir, { recursive: true });
  await writeFile(
    join(legacyDir, "2026-01-02T03-04-05_sess_old.jsonl"),
    [
      `{"type":"session","id":"sess_old","timestamp":"2026-01-02T03:04:05.000Z","cwd":${JSON.stringify(resolved)}}`,
      '{"type":"message","id":"u1","timestamp":"2026-01-02T03:04:06.000Z","message":{"role":"user","content":[{"type":"text","text":"old remote"}]}}',
    ].join("\n"),
  );
  const listed = await registry.list(identity);
  assert.deepEqual(listed.map((item) => item.sessionId).sort(), ["sess_old", "sess_ssh"]);
  await rm(root, { recursive: true, force: true });
});

test("delete removes a cold fork file and a live session file", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-host-"));
  const registry = new HostSessionRegistry({
    storageRoot: root,
    nativeSessionsRoot: join(root, "pi-sessions"),
    createSession: async (input) => new FakePiSession(input.sessionId, input.sessionFile),
  });
  const dir = join(root, "pi-host-sessions", Buffer.from(root).toString("base64url"));
  await mkdir(dir, { recursive: true });
  const forkFile = join(dir, "2026-01-02T03-04-05_01fork.jsonl");
  await writeFile(
    forkFile,
    [
      '{"type":"session","id":"01fork","timestamp":"2026-01-02T03:04:05.000Z","cwd":"/work"}',
      '{"type":"message","id":"u1","timestamp":"2026-01-02T03:04:06.000Z","message":{"role":"user","content":[{"type":"text","text":"forked"}]}}',
    ].join("\n"),
  );
  const live = await registry.create({ workspacePath: root, sessionId: "sess_live" });
  await writeFile(
    live.sessionFile,
    [
      '{"type":"session","id":"sess_live","timestamp":"2026-01-02T03:04:05.000Z","cwd":"/work"}',
      '{"type":"message","id":"u1","timestamp":"2026-01-02T03:04:06.000Z","message":{"role":"user","content":[{"type":"text","text":"live"}]}}',
    ].join("\n"),
  );
  assert.equal(await registry.delete("01fork", root), true);
  assert.equal(await registry.delete("sess_live", root), true);
  await assert.rejects(access(forkFile));
  await assert.rejects(access(live.sessionFile));
  assert.equal(registry.get("sess_live"), undefined);
  await rm(root, { recursive: true, force: true });
});

test("list 与冷打开都从 jsonl header 还原分叉来源", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-host-fork-"));
  const registry = new HostSessionRegistry({
    storageRoot: root,
    nativeSessionsRoot: join(root, "pi-sessions"),
    createSession: async (input) => new FakePiSession(input.sessionId, input.sessionFile),
  });
  const dir = join(root, "pi-host-sessions", Buffer.from(root).toString("base64url"));
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, "2026-01-02T03-04-05_sess_parent.jsonl"),
    [
      '{"type":"session","id":"sess_parent","timestamp":"2026-01-02T03:04:05.000Z","cwd":"/work"}',
      '{"type":"message","id":"u1","timestamp":"2026-01-02T03:04:06.000Z","message":{"role":"user","content":[{"type":"text","text":"root"}]}}',
    ].join("\n"),
  );
  await writeFile(
    join(dir, "sess_child.jsonl"),
    [
      '{"type":"session","id":"sess_child","timestamp":"2026-01-02T03:05:00.000Z","cwd":"/work","parentSession":"/work/2026-01-02T03-04-05_sess_parent.jsonl"}',
      '{"type":"message","id":"u1","timestamp":"2026-01-02T03:05:01.000Z","message":{"role":"user","content":[{"type":"text","text":"branch"}]}}',
    ].join("\n"),
  );

  const listed = await registry.list(root);
  assert.equal(
    listed.find((item) => item.sessionId === "sess_child")?.parentSessionId,
    "sess_parent",
  );
  assert.equal(
    listed.find((item) => item.sessionId === "sess_parent")?.parentSessionId,
    undefined,
  );

  // 冷打开也要带着来源，否则打开会话后的实时摘要会把自己的边冲掉。
  const found = await registry.find("sess_child");
  assert.equal(found?.parentSessionId, "sess_parent");
  const opened = await registry.create({ workspacePath: root, sessionId: "sess_child" });
  assert.equal(opened.parentSessionId, "sess_parent");
  await rm(root, { recursive: true, force: true });
});

test("关掉的扩展命令回执不再从快照里弹回来", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-host-notice-"));
  const fakes = new Map<string, FakePiSession>();
  const registry = new HostSessionRegistry({
    storageRoot: root,
    nativeSessionsRoot: join(root, "pi-sessions"),
    createSession: async (input) => {
      const fake = new FakePiSession(input.sessionId, input.sessionFile);
      fakes.set(input.sessionId, fake);
      return fake;
    },
  });
  const hosted = await registry.create({ workspacePath: root });
  const fake = fakes.get(hosted.sessionId);
  assert.ok(fake);
  // 客户端要靠这条增量收掉已经在别的端/别的时刻打开的弹窗，只改快照不发帧不够。
  const cleared: Array<string | null> = [];
  hosted.onDeltas((deltas) => {
    for (const delta of deltas) {
      if (delta.op === "state.updated" && "extensionNotice" in delta.patch) {
        cleared.push(delta.patch.extensionNotice?.id ?? null);
      }
    }
  });
  fake.slashCommands = [
    { name: "pi-models", description: "update models", inputHint: "/pi-models", source: "extension" },
  ];
  // 命令跑到一半停住：弹窗是在命令跑着的时候攒出来的，后台再放它结束。
  let finishCommand: (() => void) | undefined;
  fake.prompt = () =>
    new Promise((resolve) => {
      finishCommand = () => resolve(true);
    });
  void hosted.bridge.admitSend({
    text: "/pi-models",
    clientId: "c",
    commandId: "1",
    delivery: "startNow",
    streaming: false,
  });
  for (let i = 0; i < 20 && !hosted.projector.getSnapshot().extensionCommandActive; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(hosted.projector.getSnapshot().extensionCommandActive, true);
  const notify = (message: string) =>
    fake.emit({
      type: "extension_ui_request",
      id: "n1",
      method: "notify",
      message,
      notifyType: "info",
    });
  notify("lens: 已更新 13 个模型");
  const first = hosted.projector.getSnapshot().extensionNotice;
  assert.equal(first?.text, "lens: 已更新 13 个模型");

  // 关掉就是把这条回执从快照里清掉。只在界面上藏起来的话，切回会话会重新弹一次。
  assert.equal(hosted.dismissExtensionNotice(first!.id), true);
  assert.equal(hosted.projector.getSnapshot().extensionNotice, null);
  assert.equal(cleared.at(-1), null);
  // 重复关闭是无害幂等，不能改别人的回执。
  assert.equal(hosted.dismissExtensionNotice(first!.id), false);

  // 命令还在跑时又来了输出：另开一个弹窗，只带关掉之后的内容。
  notify("lens: 已更新 14 个模型");
  const second = hosted.projector.getSnapshot().extensionNotice;
  assert.ok(second);
  assert.notEqual(second.id, first!.id);
  assert.equal(second.text, "lens: 已更新 14 个模型");

  // 命令跑完、会话回到空闲：这条回执仍挂在快照上，切回会话会再弹——
  // 也就是说「关掉才清」是唯一的清空时机，关框必须真的走到宿主。
  finishCommand?.();
  for (let i = 0; i < 20 && hosted.projector.getSnapshot().extensionCommandActive; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(hosted.projector.getSnapshot().extensionCommandActive, false);
  assert.equal(hosted.projector.getSnapshot().extensionNotice?.id, second.id);
  // 命令跑完之后再关（真实操作里最常见的那条路）同样能把快照清干净。
  assert.equal(hosted.dismissExtensionNotice(second.id), true);
  assert.equal(hosted.projector.getSnapshot().extensionNotice, null);
  assert.equal(cleared.at(-1), null);

  await hosted.dispose();
  await rm(root, { recursive: true, force: true });
});

test("UI 设计模式的审查 done 后自动关掉模式", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-host-"));
  const fakes = new Map<string, FakePiSession>();
  const registry = new HostSessionRegistry({
    storageRoot: root,
    nativeSessionsRoot: join(root, "pi-sessions"),
    createSession: async (input) => {
      const fake = new FakePiSession(input.sessionId, input.sessionFile);
      fakes.set(input.sessionId, fake);
      return fake;
    },
  });
  try {
    const hosted = await registry.create({ workspacePath: root });
    const fake = fakes.get(hosted.sessionId);
    assert.ok(fake);
    const notify = (message: string) => {
      fake.emit({
        type: "extension_ui_request",
        id: "n1",
        method: "notify",
        message,
        notifyType: "info",
      });
    };
    hosted.setUiDesignMode(true);
    assert.equal(hosted.isUiDesignMode(), true);

    // 用户直接关掉审查页：不是 done，模式留着。
    fake.designReviewSettles = true;
    notify("Annotation session closed.");
    assert.equal(hosted.isUiDesignMode(), true);

    // 收口的不属于本模式打开的那次审查：批准也不关。
    fake.designReviewSettles = false;
    notify("Annotation approved.");
    assert.equal(hosted.isUiDesignMode(), true);

    // 批准本模式自己去打开的那次审查：自动关，状态跟着清。
    fake.designReviewSettles = true;
    notify("Annotation approved.");
    assert.equal(hosted.isUiDesignMode(), false);
    assert.deepEqual(fake.uiDesignStatusEvents, [true, false]);

    // 关掉之后就没了配对，再收口也不会重复关。
    fake.designReviewSettles = false;
    notify("Annotation closed (no feedback).");
    assert.deepEqual(fake.uiDesignStatusEvents, [true, false]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
