// OpenSpec 3.3 冷历史的 pi-host 侧验收：按工作区身份限定的 JSONL 读取。
//
// 覆盖：
// - 只读自己命名空间里的文件，不回落全库 `find`；
// - 原生目录名会把路径折叠成 `--a-b--`，撞名时由 header `cwd` 决定归属；
// - legacy `pi-host-sessions/<身份编码>` 目录名即身份，worktree cwd 保持独立；
// - 远端身份不读本地 JSONL；
// - 读不出来（目录项不是普通文件）是错误，不能当成「没有历史」；
// - 全程不启动 runtime：`createSession` 一次都不调用，注册表里也不会多出会话。
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { HostSessionRegistry } from "./session-registry.js";
import type { CreatePiSession, PiSessionPort } from "./types.js";

const HEADER_TS = "2026-01-02T03:04:05.000Z";
const HEADER_TIME = Date.parse(HEADER_TS);

/** 与 `session-registry.ts` 的 `nativeSessionDir` 同一表达式（目录名不是公开契约，测试独立算一遍）。 */
function nativeSessionDir(root: string, identity: string): string {
  const encoded = identity.startsWith("remote:") ? identity : resolve(identity);
  return join(root, `--${encoded.replace(/^[\\/]/u, "").replace(/[\\/:]/gu, "-")}--`);
}

function hostedSessionDir(root: string, identity: string): string {
  return join(root, "pi-host-sessions", Buffer.from(identity).toString("base64url"));
}

function sessionJsonl(input: {
  id: string;
  cwd: string;
  createdAt?: string;
  messages?: ReadonlyArray<{ id: string; role: "user" | "assistant"; text: string }>;
}): string {
  const lines = [
    JSON.stringify({
      type: "session",
      version: 3,
      id: input.id,
      timestamp: input.createdAt ?? HEADER_TS,
      cwd: input.cwd,
    }),
  ];
  for (const [index, message] of (input.messages ?? []).entries()) {
    lines.push(
      JSON.stringify({
        type: "message",
        id: message.id,
        timestamp: new Date(HEADER_TIME + 1_000 * (index + 1)).toISOString(),
        message: { role: message.role, content: [{ type: "text", text: message.text }] },
      }),
    );
  }
  return `${lines.join("\n")}\n`;
}

interface Harness {
  registry: HostSessionRegistry;
  createSessionCalls: () => number;
  root: string;
  sessionsRoot: string;
}

async function harness(): Promise<Harness> {
  const temp = process.platform === "win32" ? "D:/tmp" : tmpdir();
  await mkdir(temp, { recursive: true });
  const root = await mkdtemp(join(temp, "picode-history-scope-"));
  const sessionsRoot = join(root, "sessions");
  let calls = 0;
  const createSession: CreatePiSession = async (input) => {
    calls += 1;
    return {
      sessionId: input.sessionId,
      sessionFile: input.sessionFile,
      isStreaming: false,
      abort: () => Promise.resolve(),
      subscribe: () => () => undefined,
      dispose: () => undefined,
    } as unknown as PiSessionPort;
  };
  const registry = new HostSessionRegistry({
    storageRoot: root,
    nativeSessionsRoot: sessionsRoot,
    createSession,
  });
  return { registry, createSessionCalls: () => calls, root, sessionsRoot };
}

test("session file path lookup is identity-scoped and does not resume a session", async (t) => {
  const h = await harness();
  const workspace = join(h.root, "workspace");
  const other = join(h.root, "other");
  const sessionId = "session-path";
  t.after(async () => {
    await rm(h.root, { recursive: true, force: true });
  });

  const ownFile = join(hostedSessionDir(h.root, workspace), `${sessionId}.jsonl`);
  const foreignFile = join(hostedSessionDir(h.root, other), `${sessionId}.jsonl`);
  await mkdir(hostedSessionDir(h.root, workspace), { recursive: true });
  await mkdir(hostedSessionDir(h.root, other), { recursive: true });
  await writeFile(
    ownFile,
    sessionJsonl({ id: sessionId, cwd: workspace, messages: [{ id: "u-own", role: "user", text: "own" }] }),
  );
  await writeFile(
    foreignFile,
    sessionJsonl({ id: sessionId, cwd: other, messages: [{ id: "u-other", role: "user", text: "other" }] }),
  );

  assert.equal(await h.registry.getSessionFilePath({ sessionId, identity: workspace }), ownFile);
  assert.equal(await h.registry.getSessionFilePath({ sessionId, identity: join(h.root, "missing") }), null);
  assert.equal(h.createSessionCalls(), 0);
  assert.equal(h.registry.get(sessionId), undefined);
});

test("the scoped lookup reads the workspace's own jsonl without starting a runtime", async (t) => {
  const h = await harness();
  const workspace = join(h.root, "workspace");
  const sessionId = "session-own";
  t.after(async () => {
    await rm(h.root, { recursive: true, force: true });
  });

  await mkdir(nativeSessionDir(h.sessionsRoot, workspace), { recursive: true });
  await writeFile(
    join(nativeSessionDir(h.sessionsRoot, workspace), `${sessionId}.jsonl`),
    sessionJsonl({
      id: sessionId,
      cwd: workspace,
      messages: [
        { id: "u1", role: "user", text: "deploy the branch" },
        { id: "a1", role: "assistant", text: "deployed" },
      ],
    }),
  );

  const read = await h.registry.readScopedSessionHistory({ sessionId, identity: workspace });

  assert.equal(read.status, "found");
  if (read.status !== "found") return;
  assert.equal(read.sessionId, sessionId);
  assert.equal(read.identity, workspace);
  assert.equal(read.workspacePath, workspace);
  assert.equal(read.createdAt, HEADER_TIME);
  assert.match(read.content, /deploy the branch/u);
  // 冷读不建会话记录、不启动 runtime。
  assert.equal(h.createSessionCalls(), 0);
  assert.equal(h.registry.get(sessionId), undefined);
});

test("a session file in another workspace's namespace is not reachable", async (t) => {
  const h = await harness();
  const workspace = join(h.root, "workspace");
  const other = join(h.root, "other");
  const sessionId = "session-foreign";
  t.after(async () => {
    await rm(h.root, { recursive: true, force: true });
  });

  await mkdir(nativeSessionDir(h.sessionsRoot, other), { recursive: true });
  await writeFile(
    join(nativeSessionDir(h.sessionsRoot, other), `${sessionId}.jsonl`),
    sessionJsonl({
      id: sessionId,
      cwd: other,
      messages: [{ id: "u1", role: "user", text: "own this workspace" }],
    }),
  );

  // 全库查找能找到它：正因为如此，限定读取必须不走这条路径。
  assert.ok(await h.registry.find(sessionId));
  assert.deepEqual(await h.registry.readScopedSessionHistory({ sessionId, identity: workspace }), {
    status: "missing",
  });
  assert.equal(h.createSessionCalls(), 0);
});

test("a folded native directory never widens the workspace: the header cwd decides", async (t) => {
  const h = await harness();
  // `--…-a-b--` 对 `…/a/b` 与 `…/a-b` 是同一个目录名，归属只能看 header。
  const colliding = join(h.root, "fold", "a", "b");
  const owner = join(h.root, "fold", "a-b");
  const sessionId = "session-folded";
  t.after(async () => {
    await rm(h.root, { recursive: true, force: true });
  });

  assert.equal(
    nativeSessionDir(h.sessionsRoot, colliding),
    nativeSessionDir(h.sessionsRoot, owner),
  );
  await mkdir(nativeSessionDir(h.sessionsRoot, colliding), { recursive: true });
  await writeFile(
    join(nativeSessionDir(h.sessionsRoot, colliding), `${sessionId}.jsonl`),
    sessionJsonl({ id: sessionId, cwd: owner }),
  );

  assert.deepEqual(await h.registry.readScopedSessionHistory({ sessionId, identity: colliding }), {
    status: "missing",
  });
  const owned = await h.registry.readScopedSessionHistory({ sessionId, identity: owner });
  assert.equal(owned.status, "found");
  if (owned.status !== "found") return;
  assert.equal(owned.identity, owner);
});

test("the legacy hosted namespace keeps the worktree cwd separate from the identity", async (t) => {
  const h = await harness();
  const workspace = join(h.root, "workspace");
  const worktree = join(h.root, "workspace", ".worktrees", "bug-xxx");
  const sessionId = "session-worktree";
  t.after(async () => {
    await rm(h.root, { recursive: true, force: true });
  });

  await mkdir(hostedSessionDir(h.root, workspace), { recursive: true });
  await writeFile(
    join(hostedSessionDir(h.root, workspace), `${sessionId}.jsonl`),
    sessionJsonl({ id: sessionId, cwd: worktree }),
  );

  const read = await h.registry.readScopedSessionHistory({ sessionId, identity: workspace });
  assert.equal(read.status, "found");
  if (read.status !== "found") return;
  // 身份仍是限定查找的工作区 key，cwd 只是独立的文件基准。
  assert.equal(read.identity, workspace);
  assert.equal(read.workspacePath, worktree);
  assert.equal(h.createSessionCalls(), 0);
});

test("a remote identity is never served from local jsonl", async (t) => {
  const h = await harness();
  const remote = "remote:ssh:host-1:22:dev:/srv/app";
  const sessionId = "session-remote";
  t.after(async () => {
    await rm(h.root, { recursive: true, force: true });
  });

  await mkdir(hostedSessionDir(h.root, remote), { recursive: true });
  const file = join(hostedSessionDir(h.root, remote), `${sessionId}.jsonl`);
  await writeFile(file, sessionJsonl({ id: sessionId, cwd: "/srv/app", messages: [{ id: "u", role: "user", text: "remote" }] }));

  assert.deepEqual(await h.registry.readScopedSessionHistory({ sessionId, identity: remote }), {
    status: "missing",
  });
  assert.equal(await h.registry.getSessionFilePath({ sessionId, identity: remote }), file);
  assert.equal(h.createSessionCalls(), 0);
});

test("a session without a summary is still located inside its own namespace", async (t) => {
  const h = await harness();
  const workspace = join(h.root, "workspace");
  const sessionId = "session-header-only";
  t.after(async () => {
    await rm(h.root, { recursive: true, force: true });
  });

  // 只有 header（还没写出可做标题的消息）：摘要为 null，但转录属于这个工作区。
  await mkdir(nativeSessionDir(h.sessionsRoot, workspace), { recursive: true });
  await writeFile(
    join(nativeSessionDir(h.sessionsRoot, workspace), `${sessionId}.jsonl`),
    sessionJsonl({ id: sessionId, cwd: workspace }),
  );

  const read = await h.registry.readScopedSessionHistory({ sessionId, identity: workspace });
  assert.equal(read.status, "found");
  if (read.status !== "found") return;
  assert.equal(read.workspacePath, workspace);
});

test("an unreadable session file is an error, not an empty history", async (t) => {
  const h = await harness();
  const workspace = join(h.root, "workspace");
  const sessionId = "session-unreadable";
  t.after(async () => {
    await rm(h.root, { recursive: true, force: true });
  });

  // 目录项以 .jsonl 结尾但不是普通文件：读取必须失败，不能报成「没有历史」。
  await mkdir(join(nativeSessionDir(h.sessionsRoot, workspace), `${sessionId}.jsonl`), {
    recursive: true,
  });

  await assert.rejects(
    () => h.registry.readScopedSessionHistory({ sessionId, identity: workspace }),
    (error: unknown) => (error as NodeJS.ErrnoException).code === "EISDIR",
  );
  assert.equal(h.createSessionCalls(), 0);
});

test("a matching filename cannot replace the Pi header session identity", async (t) => {
  const h = await harness();
  t.after(() => rm(h.root, { recursive: true, force: true }));
  const workspace = join(h.root, "workspace");
  const sessionId = "bound-session";
  const directory = nativeSessionDir(h.sessionsRoot, workspace);
  await mkdir(directory, { recursive: true });
  await writeFile(
    join(directory, `${sessionId}.jsonl`),
    sessionJsonl({ id: "other", cwd: workspace }),
  );
  assert.equal(
    (await h.registry.readScopedSessionHistory({ sessionId, identity: workspace })).status,
    "missing",
  );
  await writeFile(
    join(directory, "timestamp_bound-session.jsonl"),
    sessionJsonl({ id: sessionId, cwd: workspace }),
  );
  assert.equal(
    (await h.registry.readScopedSessionHistory({ sessionId, identity: workspace })).status,
    "found",
  );
  assert.equal(h.createSessionCalls(), 0);
});

test("a linked workspace directory is not a scoped transcript directory", async (t) => {
  const h = await harness();
  t.after(() => rm(h.root, { recursive: true, force: true }));
  const workspace = join(h.root, "workspace");
  const outside = join(h.root, "outside");
  const sessionId = "linked-session";
  await mkdir(h.sessionsRoot, { recursive: true });
  await mkdir(outside);
  await writeFile(
    join(outside, `${sessionId}.jsonl`),
    sessionJsonl({ id: sessionId, cwd: workspace }),
  );
  await symlink(outside, nativeSessionDir(h.sessionsRoot, workspace), "junction");
  await assert.rejects(h.registry.readScopedSessionHistory({ sessionId, identity: workspace }));
});

test("an over-limit cold transcript is not served as partial history", async (t) => {
  const h = await harness();
  t.after(() => rm(h.root, { recursive: true, force: true }));
  const workspace = join(h.root, "workspace");
  const directory = nativeSessionDir(h.sessionsRoot, workspace);
  const sessionId = "oversized-session";
  const file = join(directory, `${sessionId}.jsonl`);
  await mkdir(directory, { recursive: true });
  await writeFile(file, sessionJsonl({ id: sessionId, cwd: workspace }));
  await truncate(file, 16 * 1024 * 1024 + 1);
  await assert.rejects(
    h.registry.readScopedSessionHistory({ sessionId, identity: workspace }),
    /read limit/u,
  );
});
