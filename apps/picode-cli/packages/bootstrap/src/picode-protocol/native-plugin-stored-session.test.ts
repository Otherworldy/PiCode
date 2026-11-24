/**
 * OpenSpec 3.3「存储会话只读作用域」的验收：会话元数据 + Pi JSONL 实际路径两个事实。
 *
 * 覆盖：
 * - 只有两个事实同时成立才解析成功（legacy 身份目录的 worktree cwd、原生折叠目录的撞名）；
 * - 元数据缺失、工作区 key 不一致、转录只在别的工作区命名空间、远端身份、路径形态 ID 全部拒绝；
 * - 解析只读：真实 `HostSessionRegistry` 下 `createSession` 一次都没调用，注册表里也不会多出会话。
 *
 * 运行（仓库根目录）：
 * `pnpm exec tsx --test apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-stored-session.test.ts`
 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import type { ProjectId, SessionId, SessionInfo } from "@picode/contracts";
import { HostSessionRegistry, type RegistryOptions } from "@picode/pi-host";
import {
  createNativePluginStoredSessionResolver,
  resolveNativePluginStoredSessionScope,
  type NativePluginStoredSessionPorts,
} from "./native-plugin-stored-session.js";

type CreatePiSession = RegistryOptions["createSession"];

const HEADER_TS = "2026-01-02T03:04:05.000Z";
const HEADER_TIME = Date.parse(HEADER_TS);

/** 与 `session-registry.ts` 的 `nativeSessionDir` 同一表达式（目录名不是公开契约，测试独立算一遍）。 */
function nativeSessionDir(root: string, identity: string): string {
  const encoded = resolve(identity);
  return join(root, `--${encoded.replace(/^[\\/]/u, "").replace(/[\\/:]/gu, "-")}--`);
}

function hostedSessionDir(root: string, identity: string): string {
  return join(root, "pi-host-sessions", Buffer.from(identity).toString("base64url"));
}

function sessionJsonl(input: { id: string; cwd: string }): string {
  return `${[
    JSON.stringify({
      cwd: input.cwd,
      id: input.id,
      timestamp: HEADER_TS,
      type: "session",
      version: 3,
    }),
    JSON.stringify({
      id: `${input.id}-u1`,
      message: { content: [{ text: "stored turn", type: "text" }], role: "user" },
      timestamp: new Date(HEADER_TIME + 1_000).toISOString(),
      type: "message",
    }),
  ].join("\n")}\n`;
}

interface Harness {
  registry: HostSessionRegistry;
  root: string;
  sessionsRoot: string;
  /** 冷读不能启动 runtime：这条计数必须始终为 0。 */
  createSessionCalls: () => number;
}

async function harness(): Promise<Harness> {
  // Windows 上 `tmpdir()` 可能在系统盘外的短路径，与仓库其它验收一致用 D:/tmp。
  const temp = process.platform === "win32" ? "D:/tmp" : tmpdir();
  await mkdir(temp, { recursive: true });
  const root = await mkdtemp(join(temp, "picode-stored-session-"));
  const sessionsRoot = join(root, "sessions");
  let calls = 0;
  const createSession: CreatePiSession = async (input) => {
    calls += 1;
    return {
      abort: () => Promise.resolve(),
      dispose: () => undefined,
      isStreaming: false,
      sessionFile: input.sessionFile,
      sessionId: input.sessionId,
      subscribe: () => () => undefined,
    } as unknown as Awaited<ReturnType<CreatePiSession>>;
  };
  const registry = new HostSessionRegistry({
    createSession,
    nativeSessionsRoot: sessionsRoot,
    storageRoot: root,
  });
  return { createSessionCalls: () => calls, registry, root, sessionsRoot };
}

function sessionInfo(patch: Partial<SessionInfo> = {}): SessionInfo {
  return {
    directory: "D:/work/app",
    id: "session-1" as SessionId,
    projectID: "project-1" as ProjectId,
    slug: "session-1",
    taskType: "interactive",
    time: { created: HEADER_TIME, updated: HEADER_TIME },
    title: "Stored session",
    version: "1.0.0",
    ...patch,
  };
}

/** 记录读口的调用：证明无效请求不读元数据、也不定位转录。 */
function ports(
  h: Harness,
  metadata: SessionInfo | null | (() => Promise<SessionInfo | null>),
): NativePluginStoredSessionPorts & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    async readSession(sessionId) {
      calls.push(`session:${String(sessionId)}`);
      return typeof metadata === "function" ? await metadata() : metadata;
    },
    async readTranscript(input) {
      calls.push(`transcript:${input.identity}`);
      return await h.registry.readScopedSessionHistory(input);
    },
  };
}

async function withHarness(run: (h: Harness) => Promise<void>): Promise<void> {
  const h = await harness();
  try {
    await run(h);
  } finally {
    await rm(h.root, { force: true, recursive: true });
  }
}

test("resolves a stored session only when metadata and the actual jsonl agree", async () => {
  await withHarness(async (h) => {
    const workspace = join(h.root, "workspace");
    const worktree = join(h.root, "workspace", ".worktrees", "bug-xxx");
    const sessionId = "session-verified";
    // legacy 身份目录：目录名即身份，worktree cwd 不改变归属。
    await mkdir(hostedSessionDir(h.root, workspace), { recursive: true });
    await writeFile(
      join(hostedSessionDir(h.root, workspace), `${sessionId}.jsonl`),
      sessionJsonl({ cwd: worktree, id: sessionId }),
    );
    const metadata = sessionInfo({
      directory: workspace,
      id: sessionId as SessionId,
      path: workspace,
    });
    const read = ports(h, metadata);

    const resolution = await resolveNativePluginStoredSessionScope({
      ...read,
      sessionId,
      workspaceKey: workspace,
    });

    assert.equal(resolution.status, "verified", JSON.stringify(resolution));
    if (resolution.status !== "verified") return;
    // 实际路径来自限定读口：解析结果就是 Pi 转录那一份，不是另算的。
    assert.equal(resolution.scope.sessionId, sessionId);
    assert.equal(resolution.scope.workspaceKey, workspace);
    assert.equal(resolution.scope.sessionFile, join(hostedSessionDir(h.root, workspace), `${sessionId}.jsonl`));
    assert.equal(resolution.scope.workspacePath, worktree);
    assert.deepEqual(read.calls, [`session:${sessionId}`, `transcript:${workspace}`]);
    // 冷读不建会话记录、不启动 runtime。
    assert.equal(h.createSessionCalls(), 0);
    assert.equal(h.registry.get(sessionId), undefined);
  });
});

test("resolves a native-directory session whose header cwd proves the workspace", async () => {
  await withHarness(async (h) => {
    const workspace = join(h.root, "workspace");
    const sessionId = "session-native";
    await mkdir(nativeSessionDir(h.sessionsRoot, workspace), { recursive: true });
    await writeFile(
      join(nativeSessionDir(h.sessionsRoot, workspace), `${sessionId}.jsonl`),
      sessionJsonl({ cwd: workspace, id: sessionId }),
    );

    const resolution = await createNativePluginStoredSessionResolver(
      ports(h, sessionInfo({ directory: workspace, id: sessionId as SessionId })),
    )({ sessionId, workspaceKey: workspace });

    assert.equal(resolution.status, "verified", JSON.stringify(resolution));
    if (resolution.status !== "verified") return;
    assert.equal(resolution.scope.sessionFile, join(nativeSessionDir(h.sessionsRoot, workspace), `${sessionId}.jsonl`));
    assert.equal(h.createSessionCalls(), 0);
  });
});

test("never borrows a transcript stored under another workspace namespace", async () => {
  await withHarness(async (h) => {
    const workspace = join(h.root, "workspace");
    const other = join(h.root, "other");
    const sessionId = "session-foreign";
    await mkdir(nativeSessionDir(h.sessionsRoot, other), { recursive: true });
    await writeFile(
      join(nativeSessionDir(h.sessionsRoot, other), `${sessionId}.jsonl`),
      sessionJsonl({ cwd: other, id: sessionId }),
    );
    // 全库查找能找到它：限定解析必须不走这一条。
    assert.ok(await h.registry.find(sessionId));

    const resolution = await resolveNativePluginStoredSessionScope({
      ...ports(h, sessionInfo({ directory: other, id: sessionId as SessionId })),
      sessionId,
      workspaceKey: workspace,
    });

    // 元数据说「另一个工作区」：两者都在别处，按该工作区没有这个会话结束。
    assert.deepEqual(resolution, { reason: "stored_session_metadata_conflict", status: "unverified" });
    assert.equal(h.createSessionCalls(), 0);
  });
});

test("a folded native directory never widens the workspace", async () => {
  await withHarness(async (h) => {
    const colliding = join(h.root, "fold", "a", "b");
    const owner = join(h.root, "fold", "a-b");
    const sessionId = "session-folded";
    assert.equal(nativeSessionDir(h.sessionsRoot, colliding), nativeSessionDir(h.sessionsRoot, owner));
    await mkdir(nativeSessionDir(h.sessionsRoot, colliding), { recursive: true });
    await writeFile(
      join(nativeSessionDir(h.sessionsRoot, colliding), `${sessionId}.jsonl`),
      sessionJsonl({ cwd: owner, id: sessionId }),
    );

    const resolution = await resolveNativePluginStoredSessionScope({
      ...ports(h, sessionInfo({ directory: colliding, id: sessionId as SessionId })),
      sessionId,
      workspaceKey: colliding,
    });

    // 目录名撞名时归属只能看 header：cwd 属于另一个工作区，按没有这个会话结束。
    assert.deepEqual(resolution, { reason: "stored_session_transcript_missing", status: "unverified" });
    assert.equal(h.createSessionCalls(), 0);
  });
});

test("requires both facts: metadata alone or jsonl alone is unverified", async () => {
  await withHarness(async (h) => {
    const workspace = join(h.root, "workspace");
    const sessionId = "session-both-facts";
    await mkdir(hostedSessionDir(h.root, workspace), { recursive: true });
    await writeFile(
      join(hostedSessionDir(h.root, workspace), `${sessionId}.jsonl`),
      sessionJsonl({ cwd: workspace, id: sessionId }),
    );

    // 元数据缺失：即使转录就摆在该工作区目录里也不解析。
    const missing = ports(h, null);
    assert.deepEqual(
      await resolveNativePluginStoredSessionScope({ ...missing, sessionId, workspaceKey: workspace }),
      { reason: "stored_session_metadata_missing", status: "unverified" },
    );
    assert.deepEqual(missing.calls, [`session:${sessionId}`]);

    // 元数据存在但拿不到工作区 key：无法证明归属，fail closed。
    const unverifiable = ports(h, sessionInfo({ directory: undefined, id: sessionId as SessionId }));
    assert.deepEqual(
      await resolveNativePluginStoredSessionScope({ ...unverifiable, sessionId, workspaceKey: workspace }),
      { reason: "stored_session_metadata_unverifiable", status: "unverified" },
    );
    assert.deepEqual(unverifiable.calls, [`session:${sessionId}`]);

    // 元数据完整但转录不在该工作区命名空间：不读正文。
    const notStored = ports(
      h,
      sessionInfo({ directory: workspace, id: "session-not-stored" as SessionId }),
    );
    assert.deepEqual(
      await resolveNativePluginStoredSessionScope({
        ...notStored,
        sessionId: "session-not-stored",
        workspaceKey: workspace,
      }),
      { reason: "stored_session_transcript_missing", status: "unverified" },
    );
    assert.equal(h.createSessionCalls(), 0);
  });
});

test("rejects remote workspaces and path-shaped session ids before any read", async () => {
  await withHarness(async (h) => {
    const remote = "remote:ssh:host-1:22:dev:/srv/app";
    const read = ports(h, sessionInfo({ id: "session-remote" as SessionId }));

    assert.deepEqual(
      await resolveNativePluginStoredSessionScope({
        ...read,
        sessionId: "session-remote",
        workspaceKey: remote,
      }),
      { reason: "stored_session_scope_unsupported", status: "unverified" },
    );
    assert.deepEqual(
      await resolveNativePluginStoredSessionScope({
        ...read,
        sessionId: "../../etc/passwd",
        workspaceKey: join(h.root, "workspace"),
      }),
      { reason: "stored_session_scope_unsupported", status: "unverified" },
    );
    assert.deepEqual(
      await resolveNativePluginStoredSessionScope({ ...read, sessionId: " ", workspaceKey: " " }),
      { reason: "stored_session_scope_unsupported", status: "unverified" },
    );
    // 无效作用域不读元数据，也不定位转录。
    assert.deepEqual(read.calls, []);
  });
});

test("a session record that still mirrors a remote identity is not a local stored session", async () => {
  await withHarness(async (h) => {
    const workspace = join(h.root, "workspace");
    const sessionId = "session-remote-mirror";
    await mkdir(hostedSessionDir(h.root, workspace), { recursive: true });
    await writeFile(
      join(hostedSessionDir(h.root, workspace), `${sessionId}.jsonl`),
      sessionJsonl({ cwd: workspace, id: sessionId }),
    );

    const resolution = await resolveNativePluginStoredSessionScope({
      ...ports(
        h,
        sessionInfo({
          directory: "remote:ssh:host-1:22:dev:/srv/app",
          id: sessionId as SessionId,
        }),
      ),
      sessionId,
      workspaceKey: workspace,
    });

    assert.deepEqual(resolution, { reason: "stored_session_metadata_conflict", status: "unverified" });
  });
});

test("a read failure is an error, not an empty stored session", async () => {
  await withHarness(async (h) => {
    const workspace = join(h.root, "workspace");
    await assert.rejects(
      resolveNativePluginStoredSessionScope({
        readSession: async () => sessionInfo({ directory: workspace, id: "session-broken" as SessionId }),
        readTranscript: async () => {
          throw new Error("EACCES");
        },
        sessionId: "session-broken",
        workspaceKey: workspace,
      }),
    );
  });
});