import assert from "node:assert/strict";
import test from "node:test";
import {
  abortLiveSubagent,
  getLiveSubagentModel,
  getLiveSubagentUsage,
  hasLiveSubagent,
  liveSubagentPanelStatus,
  listLiveSubagents,
  noteLiveSubagentUsage,
  selectLiveSubagents,
  setLiveSubagentModel,
  subagentControlWorks,
  subscribeLiveSubagents,
  trackLiveSubagent,
} from "./live-subagents.js";
import { PiToV4Projector } from "./projector.js";

test("live registrations isolate parent instances, including stopped children until release", async () => {
  const owner = { sessionId: "parent", identity: "remote:one:/project" };
  const replacement = { ...owner };
  const childId = "owned-child";
  let stopped = 0;
  const events: string[] = [];
  const unsubscribe = subscribeLiveSubagents((event) => {
    if (event.owner === owner) events.push(event.kind);
  });
  const release = trackLiveSubagent(childId, {
    owner,
    title: "Work before the session file exists",
    abort: () => {
      stopped += 1;
    },
    getModel: () => ({ provider: "acme", model: "small", thought: "low" }),
    setModel: async () => true,
  });
  try {
    assert.deepEqual(
      listLiveSubagents(owner).map((child) => child.childSessionId),
      [childId],
    );
    assert.deepEqual(listLiveSubagents(replacement), []);
    assert.equal(abortLiveSubagent(childId, replacement), false);
    assert.equal(abortLiveSubagent(childId, owner), true);
    assert.equal(abortLiveSubagent(childId, owner), false);
    assert.equal(stopped, 1);
    assert.equal(listLiveSubagents(owner)[0]?.stopping, true);
    assert.equal(
      await setLiveSubagentModel(
        childId,
        { provider: "acme", model: "large", thought: "low" },
        owner,
      ),
      false,
    );
    release();
    assert.deepEqual(listLiveSubagents(owner), []);
    assert.deepEqual(events, ["started", "stopping", "settled"]);
  } finally {
    release();
    unsubscribe();
  }
});

test("cancel aborts only the tracked subagent", async () => {
  const stopped: string[] = [];
  let model = { provider: "acme", model: "small", thought: "low" };
  const release = trackLiveSubagent("child-1", {
    abort: () => stopped.push("child-1"),
    getModel: () => model,
    setModel: async (next) => {
      model = next;
      return true;
    },
  });
  assert.equal(hasLiveSubagent("child-1"), true);
  assert.equal(abortLiveSubagent("missing"), false);
  assert.equal(
    await setLiveSubagentModel("child-1", { provider: "acme", model: "large", thought: "high" }),
    true,
  );
  assert.deepEqual(getLiveSubagentModel("child-1"), {
    provider: "acme",
    model: "large",
    thought: "high",
  });
  assert.equal(abortLiveSubagent("child-1"), true);
  assert.deepEqual(stopped, ["child-1"]);
  release();
  assert.equal(hasLiveSubagent("child-1"), false);
  assert.equal(abortLiveSubagent("child-1"), false);
});

test("usage accumulates only while the child is live", () => {
  const release = trackLiveSubagent("child-usage", {
    abort: () => undefined,
    getModel: () => ({ provider: "acme", model: "small", thought: "low" }),
    setModel: async () => true,
  });
  assert.equal(getLiveSubagentUsage("child-usage"), undefined);
  noteLiveSubagentUsage("child-usage", {
    inputTokens: 10,
    cacheReadTokens: 90,
    cacheWriteTokens: 0,
    outputTokens: 5,
    llmDurationMs: 1_000,
    ttftMs: 200,
  });
  noteLiveSubagentUsage("child-usage", {
    inputTokens: 1,
    cacheReadTokens: 9,
    cacheWriteTokens: 0,
    outputTokens: 2,
    llmDurationMs: 500,
    ttftMs: 100,
  });
  assert.deepEqual(getLiveSubagentUsage("child-usage"), {
    inputTokens: 11,
    cacheReadTokens: 99,
    cacheWriteTokens: 0,
    outputTokens: 7,
    llmDurationMs: 1_500,
    ttftMs: 300,
  });
  // 没有活子会话时不记账，也不报错。
  noteLiveSubagentUsage("missing", {
    inputTokens: 1,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 1,
  });
  release();
  assert.equal(getLiveSubagentUsage("child-usage"), undefined);
});

test("running rows follow the live table, not the file status", () => {
  const children = [
    { childSessionId: "ghost", status: "running" },
    { childSessionId: "live", status: "success" },
    { childSessionId: "stopped", status: "running" },
  ];
  const live = new Set(["live", "stopped"]);
  const visible = selectLiveSubagents(children, (id) => live.has(id), new Set(["stopped"]));
  assert.deepEqual(
    visible.map((child) => child.childSessionId),
    ["live"],
  );
  assert.equal(liveSubagentPanelStatus("success"), "running");
  assert.equal(liveSubagentPanelStatus("blocked"), "blocked");
});

test("stop control is only the live child, and bash works stay put", () => {
  const works = subagentControlWorks(
    [
      { childSessionId: "live", title: "scout", startedAt: 5 },
      { childSessionId: "dead", title: "old", startedAt: 1 },
      { childSessionId: "live", title: "duplicate", startedAt: 9 },
    ],
    (id) => id === "live",
  );
  assert.equal(works.length, 1);
  assert.equal(works[0]?.workId, "live");
  assert.equal(works[0]?.kind, "subagent");
  assert.equal(works[0]?.cancellable, true);
  assert.equal(works[0]?.childSessionId, "live");

  const projector = new PiToV4Projector("s1", "e1");
  projector.replaceManagedProcesses([
    {
      workId: "pi-process:proc_1",
      kind: "bash",
      title: "sleep",
      status: "running",
      startedAt: 1,
      cancellable: true,
      anchorRowId: null,
    },
  ]);
  projector.replaceSubagentWorks(works);
  assert.deepEqual(
    projector.getSnapshot().backgroundWorks.map((work) => work.workId),
    ["pi-process:proc_1", "live"],
  );
  projector.replaceSubagentWorks([]);
  assert.deepEqual(
    projector.getSnapshot().backgroundWorks.map((work) => work.workId),
    ["pi-process:proc_1"],
  );
  assert.equal(projector.replaceSubagentWorks([]).length, 0);
  projector.replaceManagedProcesses([]);
  assert.deepEqual(projector.getSnapshot().backgroundWorks, []);
});
