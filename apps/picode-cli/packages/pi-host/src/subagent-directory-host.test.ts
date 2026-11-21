import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import test from "node:test";
import { trackLiveSubagent } from "./live-subagents.js";
import { HostSessionRegistry } from "./session-registry.js";
import type { CreatePiSessionInput, PiSessionPort } from "./types.js";

test("a child appears before its file and hands off to the completed directory without losing its ID", async (t) => {
  const temp = process.platform === "win32" ? "D:/tmp" : tmpdir();
  await mkdir(temp, { recursive: true });
  const root = await mkdtemp(join(temp, "picode-subagent-host-"));
  const owners = new Map<string, NonNullable<CreatePiSessionInput["subagentOwner"]>>();
  const registry = new HostSessionRegistry({
    storageRoot: root,
    nativeSessionsRoot: join(root, "sessions"),
    createSession: async (input) => {
      assert.ok(input.subagentOwner);
      owners.set(input.sessionId, input.subagentOwner);
      return {
        sessionId: input.sessionId,
        sessionFile: input.sessionFile,
        isStreaming: false,
        abort: () => Promise.resolve(),
        subscribe: () => () => undefined,
        dispose: () => undefined,
      } as unknown as PiSessionPort;
    },
  });
  const parent = await registry.create({ workspacePath: root });
  const other = await registry.create({ workspacePath: root });
  t.after(async () => {
    await Promise.all([parent.dispose(), other.dispose()]);
    await rm(root, { recursive: true, force: true });
  });
  const original = await parent.readSubagentDirectory();
  const id = "child-before-file";
  const release = trackLiveSubagent(id, {
    owner: owners.get(parent.sessionId),
    title: "Test task",
    agentName: "worker",
    startedAt: 1,
    abort: () => undefined,
    getModel: () => ({ provider: "test", model: "small", thought: "low" }),
    setModel: async () => true,
  });
  t.after(release);
  const snapshot = () => parent.projector.getSnapshot();
  assert.equal(snapshot().subagents?.running[0]?.childSessionId, id);
  assert.equal(snapshot().backgroundWorks[0]?.workId, id);
  assert.deepEqual(other.projector.getSnapshot().subagents?.running, []);
  assert.equal(await other.cancelManagedProcess(id), "missing");
  assert.equal(await parent.cancelManagedProcess(id), "killed");
  assert.equal(parent.hasResidencyBlockingWork, true);
  assert.deepEqual(snapshot().subagents?.running, []);
  assert.deepEqual(snapshot().subagents?.childSessionIds, [id]);

  const childDir = join(dirname(parent.sessionFile), basename(parent.sessionFile, ".jsonl"), "picode-subagent");
  await mkdir(childDir, { recursive: true });
  await writeFile(join(childDir, `${id}.jsonl`), [
    { type: "session", id, timestamp: "2026-01-01T00:00:00Z" },
    { type: "custom", id: "settled", parentId: null, timestamp: "2026-01-01T00:00:02Z", customType: "picode-subagent-settlement", data: { status: "cancelled", title: "Test task" } },
  ].map((line) => JSON.stringify(line)).join("\n"));
  const published = Promise.withResolvers<void>();
  const unsubscribe = parent.onDeltas(() => {
    if (snapshot().subagents?.endedTotal === 1) published.resolve();
  });
  t.after(unsubscribe);
  release();
  assert.deepEqual(snapshot().subagents?.childSessionIds, [id]);
  await published.promise;
  const ended = await parent.readSubagentDirectory();
  assert.notEqual(ended.view.revision, original.view.revision);
  assert.equal(ended.view.revision, snapshot().subagents?.revision);
  assert.equal(ended.view.ended[0]?.status, "cancelled");
  assert.deepEqual(snapshot().subagents?.childSessionIds, [id]);
  assert.equal(parent.hasResidencyBlockingWork, false);
});
