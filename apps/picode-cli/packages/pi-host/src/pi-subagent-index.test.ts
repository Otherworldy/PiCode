import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import test, { type TestContext } from "node:test";
import { trackLiveSubagent } from "./live-subagents.js";
import {
  listPiSubagentChildren,
  piSubagentRevision,
  sortPiSubagentChildrenNewestFirst,
  subagentRoleFromSessionText,
} from "./pi-subagent-index.js";

test("ended subagents list newest first", () => {
  const children = [
    { childSessionId: "a", subagentType: "worker", title: "a", status: "success", endedAt: 100 },
    { childSessionId: "c", subagentType: "worker", title: "c", status: "success", endedAt: 300 },
    { childSessionId: "b", subagentType: "worker", title: "b", status: "failed", endedAt: 200 },
  ] as const;
  assert.deepEqual(
    sortPiSubagentChildrenNewestFirst(children).map((child) => child.childSessionId),
    ["c", "b", "a"],
  );
  // 没有 endedAt 的用 startedAt 兜底，两者都没有就排到最后。
  const mixed = [
    { childSessionId: "old", subagentType: "worker", title: "old", status: "success", startedAt: 10 },
    { childSessionId: "unknown", subagentType: "worker", title: "u", status: "success" },
    { childSessionId: "new", subagentType: "worker", title: "new", status: "success", endedAt: 50 },
  ] as const;
  assert.deepEqual(
    sortPiSubagentChildrenNewestFirst(mixed).map((child) => child.childSessionId),
    ["new", "old", "unknown"],
  );
  // 同一毫秒完成时按 id 倒序兜底，两次请求的顺序才不会互换。
  const tied = [
    { childSessionId: "aa", subagentType: "worker", title: "aa", status: "success", endedAt: 7 },
    { childSessionId: "zz", subagentType: "worker", title: "zz", status: "success", endedAt: 7 },
  ] as const;
  assert.deepEqual(
    sortPiSubagentChildrenNewestFirst(tied).map((child) => child.childSessionId),
    ["zz", "aa"],
  );
});

test("subagent role comes from the system prompt, not the tool name", () => {
  assert.equal(
    subagentRoleFromSessionText("You are reviewer. Inspect the change."),
    "reviewer",
  );
  assert.equal(subagentRoleFromSessionText("You are evidence-auditor. Check claims."), "evidence-auditor");
  assert.equal(subagentRoleFromSessionText("no role here"), "");
});

test("a child jsonl keeps the task title and reports the agent role", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-subagent-index-"));
  const parentFile = join(root, "parent.jsonl");
  await writeFile(
    parentFile,
    `${JSON.stringify({ type: "session", version: 3, id: "parent", cwd: root })}\n`,
  );
  const childDir = join(root, "parent", "picode-subagent");
  await mkdir(childDir, { recursive: true });
  const childFile = join(childDir, "child.jsonl");
  await writeFile(
    childFile,
    [
      JSON.stringify({
        type: "session",
        version: 3,
        id: "child-role",
        cwd: root,
        timestamp: "2026-09-22T00:00:00.000Z",
      }),
      JSON.stringify({
        type: "message",
        message: {
          role: "system",
          content: "",
          sections: { addendum: "You are reviewer. Inspect the change." },
        },
      }),
      JSON.stringify({
        type: "message",
        message: {
          role: "user",
          content: [{ type: "text", text: "Repo: D:/Study/Code/Github/ZCode audit the desktop host" }],
        },
      }),
    ].join("\n"),
  );

  const children = await listPiSubagentChildren({
    parentSessionFile: parentFile,
    parentSessionId: "parent",
  });
  assert.equal(children[0]?.subagentType, "reviewer");
  assert.match(children[0]?.title ?? "", /ZCode/);

  await writeFile(`${childFile}.role`, "scout\n");
  const named = await listPiSubagentChildren({
    parentSessionFile: parentFile,
    parentSessionId: "parent",
  });
  assert.equal(named[0]?.subagentType, "scout");
});

test("lists a Pi child jsonl beside the parent session file", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-subagent-index-"));
  const parentFile = join(root, "parent.jsonl");
  await writeFile(
    parentFile,
    `${JSON.stringify({ type: "session", version: 3, id: "parent", cwd: root })}\n`,
  );
  const childDir = join(root, "parent", "run-1");
  await mkdir(childDir, { recursive: true });
  await writeFile(
    join(childDir, "child.jsonl"),
    [
      JSON.stringify({ type: "session", version: 3, id: "child-1", cwd: root, timestamp: "2026-09-22T00:00:00.000Z" }),
      JSON.stringify({
        type: "message",
        message: { role: "user", content: [{ type: "text", text: "scout the panel" }] },
      }),
      JSON.stringify({
        type: "message",
        message: { role: "assistant", content: [{ type: "text", text: "done" }] },
      }),
    ].join("\n"),
  );

  const children = await listPiSubagentChildren({
    parentSessionFile: parentFile,
    parentSessionId: "parent",
  });

  assert.equal(children.length, 1);
  assert.equal(children[0]?.childSessionId, "child-1");
  assert.equal(children[0]?.status, "success");
  assert.match(children[0]?.title ?? "", /scout/);
});

test("lists a child written beside the unused pre-create filename", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-subagent-index-"));
  const parentFile = join(root, "2026-09-22T00-00-02-000Z_parent.jsonl");
  await writeFile(
    parentFile,
    `${JSON.stringify({ type: "session", version: 3, id: "parent", cwd: root })}
`,
  );
  const childDir = join(root, "2026-09-22T00-00-01-000Z_parent", "zcode-subagent");
  await mkdir(childDir, { recursive: true });
  await writeFile(
    join(childDir, "child.jsonl"),
    [
      JSON.stringify({ type: "session", version: 3, id: "child-2", cwd: root, timestamp: "2026-09-22T00:00:00.000Z" }),
      JSON.stringify({
        type: "message",
        message: { role: "user", content: [{ type: "text", text: "other stem" }] },
      }),
      JSON.stringify({
        type: "message",
        message: { role: "assistant", content: [{ type: "text", text: "from the other stem" }] },
      }),
    ].join("\n"),
  );

  const children = await listPiSubagentChildren({
    parentSessionFile: parentFile,
    parentSessionId: "parent",
  });
  assert.equal(children[0]?.childSessionId, "child-2");
});

test("live children stay running and a dead file with no assistant text does not", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-subagent-index-"));
  const parentFile = join(root, "parent.jsonl");
  await writeFile(
    parentFile,
    `${JSON.stringify({ type: "session", version: 3, id: "parent", cwd: root })}\n`,
  );
  const childDir = join(root, "parent");
  await mkdir(childDir, { recursive: true });
  const writeChild = async (id: string, assistant: string | undefined) => {
    await writeFile(
      join(childDir, `${id}.jsonl`),
      [
        JSON.stringify({
          type: "session",
          version: 3,
          id,
          cwd: root,
          timestamp: "2026-09-22T00:00:00.000Z",
        }),
        JSON.stringify({
          type: "message",
          message: { role: "user", content: [{ type: "text", text: "scout" }] },
        }),
        ...(assistant
          ? [
              JSON.stringify({
                type: "message",
                message: { role: "assistant", content: [{ type: "text", text: assistant }] },
              }),
            ]
          : []),
      ].join("\n"),
    );
  };
  await writeChild("child-live", "I'll start by mapping the target directories.");
  await writeChild("child-dead", undefined);
  const release = trackLiveSubagent("child-live", {
    abort() {},
    getModel: () => ({ provider: "", model: "", thought: "" }),
    setModel: async () => false,
  });
  let runningRevision = 0;
  try {
    const children = await listPiSubagentChildren({
      parentSessionFile: parentFile,
      parentSessionId: "parent",
    });
    runningRevision = piSubagentRevision(children);
    const byId = new Map(children.map((child) => [child.childSessionId, child]));
    assert.equal(byId.get("child-live")?.status, "running");
    assert.equal(byId.get("child-live")?.endedAt, undefined);
    assert.equal(byId.get("child-dead")?.status, "success");
  } finally {
    release();
  }
  const finished = await listPiSubagentChildren({
    parentSessionFile: parentFile,
    parentSessionId: "parent",
  });
  assert.equal(finished.find((child) => child.childSessionId === "child-live")?.status, "success");
  assert.notEqual(piSubagentRevision(finished), runningRevision);
});

function transcript(id: string, endedAt?: number): string {
  return [
    { type: "session", version: 3, id, timestamp: 100 },
    { type: "message", timestamp: 110, message: { role: "user", content: `Task ${id}` } },
    ...(endedAt === undefined
      ? []
      : [{ type: "message", timestamp: endedAt, message: { role: "assistant", content: "Done" } }]),
  ]
    .map((entry) => JSON.stringify(entry))
    .join("\n");
}

async function tempRoot(t: TestContext, prefix: string) {
  const root = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("enumerates and sorts all 295 children before slicing pages", async (t) => {
  const root = await tempRoot(t, "pi-subagent-index-");
  const parentSessionId = "many-children";
  const stem = `2026-09-22T00-00-02-000Z_${parentSessionId}`;
  const input = { parentSessionFile: join(root, `${stem}.jsonl`), parentSessionId };
  const actual = join(root, stem, "picode-subagent");
  const preCreate = join(root, `2026-09-22T00-00-01-000Z_${parentSessionId}`, "picode-subagent");
  await Promise.all([mkdir(actual, { recursive: true }), mkdir(preCreate, { recursive: true })]);
  const ids = Array.from({ length: 295 }, (_, i) => `child-${String(i).padStart(3, "0")}`);
  await Promise.all(
    ids.map((id, i) =>
      writeFile(join(i < 250 ? preCreate : actual, `${id}.jsonl`), transcript(id, 1000 + i)),
    ),
  );

  const children = await listPiSubagentChildren(input);
  assert.equal(children.length, 295);
  const paged = [];
  for (let offset = 0; offset < children.length; offset += 40) {
    paged.push(...children.slice(offset, offset + 40).map((child) => child.childSessionId));
  }
  assert.deepEqual(paged, ids.reverse());
  assert.equal(
    piSubagentRevision(await listPiSubagentChildren(input)),
    piSubagentRevision(children),
  );
});

test("deduplicates by child ID, keeping real transcripts and explicit legacy outcomes", async (t) => {
  const root = await tempRoot(t, "pi-subagents-index-");
  const parentSessionId = `parent-${root.split(sep).at(-1)}`;
  const stem = join(root, parentSessionId);
  const compatibility = join(root, `2026-09-22T00-00-01-000Z_${parentSessionId}`);
  await Promise.all([mkdir(stem), mkdir(compatibility)]);
  const childFile = join(stem, "original.jsonl");
  const cancelledFile = join(stem, "cancelled.jsonl");
  await Promise.all([
    writeFile(childFile, transcript("real-id", 200)),
    writeFile(`${childFile}.role`, "reviewer\n"),
    writeFile(join(compatibility, "copy.jsonl"), transcript("real-id")),
    writeFile(cancelledFile, transcript("cancelled-id", 220)),
  ]);
  const writeStatus = async (dir: string, status: object) => {
    const run = join(root, "async-subagent-runs", dir);
    await mkdir(run, { recursive: true });
    await writeFile(join(run, "status.json"), JSON.stringify(status));
  };
  await Promise.all([
    writeStatus("failed", {
      sessionId: "not-the-parent-id",
      sessionFile: join(stem, "nested", "parent-location.jsonl"),
      runId: "not-the-child-id",
      state: "failed",
      endedAt: 210,
      steps: [{ sessionFile: `${stem}${sep}.${sep}original.jsonl`, description: "Read failed" }],
    }),
    writeStatus("stale-running", {
      sessionId: parentSessionId,
      runId: "real-id",
      state: "running",
    }),
    writeStatus("cancelled", {
      sessionId: parentSessionId,
      runId: "cancelled-id",
      state: "complete",
      endedAt: 230,
      steps: [{ sessionFile: join(compatibility, "missing.jsonl"), status: "cancelled" }],
    }),
    writeStatus("similar-prefix", {
      sessionId: "not-the-parent-id",
      sessionFile: join(`${stem}-other`, "some.jsonl"),
      runId: "unrelated-id",
      state: "failed",
    }),
    writeStatus("outside-directory", {
      sessionFile: [stem, "..", "unrelated.jsonl"].join(sep),
      runId: "escaped-id",
      state: "cancelled",
    }),
  ]);

  const input = { parentSessionFile: `${stem}.jsonl`, parentSessionId };
  const children = await listPiSubagentChildren(input);
  assert.deepEqual(
    children.map((child) => [child.childSessionId, child.status, child.endedAt]),
    [
      ["cancelled-id", "cancelled", 230],
      ["real-id", "failed", 210],
    ],
  );
  assert.equal(children[0]?.sessionFile, cancelledFile);
  assert.equal(children[1]?.sessionFile, childFile);
  assert.equal(children[1]?.title, "Task real-id");
  assert.equal(children[1]?.subagentType, "reviewer");
  assert.equal(children[1]?.summary, "Read failed");

  const release = trackLiveSubagent("real-id", {
    abort() {},
    getModel: () => ({ provider: "", model: "", thought: "" }),
    setModel: async () => false,
  });
  t.after(release);
  const live = (await listPiSubagentChildren(input)).find(
    (child) => child.childSessionId === "real-id",
  );
  assert.equal(live?.status, "running");
  assert.equal(live?.endedAt, undefined);
});

test("a transcript settlement wins over stale status and an unmarked duplicate", async (t) => {
  const root = await tempRoot(t, "pi-subagent-index-");
  const id = "settled-child";
  const childDir = join(root, "parent", "picode-subagent");
  const runDir = join(root, "async-subagent-runs", "stale");
  await Promise.all([mkdir(childDir, { recursive: true }), mkdir(runDir, { recursive: true })]);
  const settled = [
    { type: "session", id, timestamp: 100 },
    {
      type: "custom",
      id: "settled",
      parentId: null,
      timestamp: 200,
      customType: "picode-subagent-settlement",
      data: { status: "cancelled", title: "Cancelled task" },
    },
  ]
    .map((line) => JSON.stringify(line))
    .join("\n");
  await Promise.all([
    writeFile(join(childDir, "settled.jsonl"), settled),
    writeFile(join(childDir, "duplicate.jsonl"), transcript(id, 300)),
    writeFile(
      join(runDir, "status.json"),
      JSON.stringify({
        sessionId: "parent",
        runId: id,
        state: "running",
      }),
    ),
  ]);
  const children = await listPiSubagentChildren({
    parentSessionFile: join(root, "parent.jsonl"),
    parentSessionId: "parent",
  });
  assert.deepEqual(
    children.map(({ title, status, endedAt }) => ({ title, status, endedAt })),
    [{ title: "Cancelled task", status: "cancelled", endedAt: 200 }],
  );
});

test("only missing paths count as empty; directory and child read errors retain their cause", async (t) => {
  const root = await tempRoot(t, "pi-subagent-index-");
  const input = { parentSessionFile: join(root, "parent.jsonl"), parentSessionId: "parent" };
  assert.deepEqual(await listPiSubagentChildren(input), []);
  const missing = join(root, "missing");
  assert.deepEqual(
    await listPiSubagentChildren({ ...input, parentSessionFile: join(missing, "parent.jsonl") }),
    [],
  );
  await writeFile(missing, "not a directory");
  await assert.rejects(
    listPiSubagentChildren({ ...input, parentSessionFile: join(missing, "parent.jsonl") }),
    { code: "ENOTDIR", path: missing },
  );
  const child = join(root, "parent", "child.jsonl");
  await mkdir(`${child}.role`, { recursive: true });
  await writeFile(child, transcript("child", 200));
  await assert.rejects(listPiSubagentChildren(input), (error: Error) => {
    assert.ok(error.message.includes(`${child}.role`));
    assert.equal((error.cause as NodeJS.ErrnoException | undefined)?.code, "EISDIR");
    return true;
  });
});

test("revision fingerprints ordered child content, not model or usage", () => {
  const child = {
    childSessionId: "aa",
    subagentType: "worker",
    title: "Task A",
    summary: "Output A",
    status: "success",
    startedAt: 100,
    endedAt: 200,
  } as const;
  const other = { ...child, childSessionId: "bb" };
  const revision = piSubagentRevision([child, other]);
  assert.equal(piSubagentRevision([]), 0);
  assert.ok(revision > 0 && Number.isSafeInteger(revision));
  assert.equal(piSubagentRevision([{ ...child }, { ...other }]), revision);
  const withUsage = { ...child, usage: { inputTokens: 10 }, modelId: "test" };
  assert.equal(piSubagentRevision([withUsage, other]), revision);
  assert.notEqual(piSubagentRevision([child]), revision);
  assert.notEqual(piSubagentRevision([other, child]), revision);
  for (const update of [
    { childSessionId: "cc" },
    { status: "running" },
    { subagentType: "scout" },
    { title: "Task B" },
    { summary: "Output B" },
    { startedAt: 101 },
    { endedAt: 201 },
  ] as const) {
    assert.notEqual(
      piSubagentRevision([{ ...child, ...update }, other]),
      revision,
      JSON.stringify(update),
    );
  }
});
