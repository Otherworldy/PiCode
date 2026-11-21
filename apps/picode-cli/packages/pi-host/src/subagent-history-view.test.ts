import assert from "node:assert/strict";
import test from "node:test";
import { createSubagentHistory } from "./subagent-history-view.js";
import type { PiSubagentChild } from "./pi-subagent-index.js";

const child: PiSubagentChild = {
  childSessionId: "child",
  subagentType: "worker",
  title: "Task",
  status: "cancelled",
  endedAt: 10,
};

test("history coalesces invalidations and shares the committed version with readers", async () => {
  const first = Promise.withResolvers<PiSubagentChild[]>();
  const started = Promise.withResolvers<void>();
  const versions: number[] = [];
  let calls = 0;
  const history = createSubagentHistory(async () => {
    calls += 1;
    started.resolve();
    return calls === 1 ? first.promise : [child];
  }, () => versions.push(history.current.revision));
  const refresh = history.refresh();
  await started.promise;
  void history.refresh();
  void history.refresh();
  first.resolve([]);
  await refresh;
  const result = await history.read();
  assert.equal(calls, 2);
  assert.deepEqual(result.ended, [child]);
  assert.deepEqual(versions, [1, result.revision]);
});

test("history preserves confirmed rows on error and ignores a scan after disposal", async () => {
  const late = Promise.withResolvers<PiSubagentChild[]>();
  const started = Promise.withResolvers<void>();
  let calls = 0;
  let publications = 0;
  const history = createSubagentHistory(async () => {
    calls += 1;
    if (calls === 1) return [child];
    if (calls === 2) throw new Error("scan failed");
    started.resolve();
    return late.promise;
  }, () => { publications += 1; });
  await history.refresh();
  await history.refresh();
  assert.deepEqual(history.current.ended, [child]);
  assert.equal(history.failed, true);
  const retry = history.read();
  await started.promise;
  history.dispose();
  try {
    await assert.rejects(retry, /subagent_directory_unavailable/);
  } finally {
    late.resolve([]);
  }
  assert.equal(publications, 2);
});
