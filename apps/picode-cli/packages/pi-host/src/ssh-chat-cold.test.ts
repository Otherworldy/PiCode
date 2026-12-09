import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { buildRemoteWorkspaceIdentity } from "@picode/shared";
import { HostSessionRegistry } from "./session-registry.js";
import { FakePiSession } from "./fake-session.js";

test("native history restores the SSH owner, not the desktop-resolved cwd or another host at the same path", async (t) => {
  const root = await mkdtemp(
    join(process.platform === "win32" ? "D:/tmp" : tmpdir(), "picode-ssh-cold-"),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const nativeSessionsRoot = join(root, "sessions"),
    project = "/same/project";
  const target = { kind: "ssh" as const, host: "fixture-a", username: "tester" },
    identity = buildRemoteWorkspaceIdentity(project, target);
  const saved = process.env.ZCODE_SSH_REMOTE;
  t.after(() => {
    if (saved === undefined) delete process.env.ZCODE_SSH_REMOTE;
    else process.env.ZCODE_SSH_REMOTE = saved;
  });
  process.env.ZCODE_SSH_REMOTE = JSON.stringify({ ...target, remotePath: project });
  const registry = new HostSessionRegistry({
    nativeSessionsRoot,
    storageRoot: root,
    createSession: async (input) => new FakePiSession(input.sessionId, input.sessionFile),
  });
  const bound = {
    version: 1 as const,
    connectionId: "a",
    operationId: "pick",
    workspaceIdentity: identity,
    remoteSessionId: "logical",
    sessionId: "cold-chat",
  };
  const hosted = await registry.create({
    workspacePath: project,
    workspaceIdentity: identity,
    sessionId: bound.sessionId,
  });
  const input = join(root, "hello.txt");
  await writeFile(input, "cold preview");
  const ref = await hosted.sshChatAttachments!.request({
    ...bound,
    action: "path",
    localPath: input,
    fileName: "hello.txt",
    mime: "text/plain",
  });
  assert.ok(ref.kind === "ssh-chat-v1");
  await hosted.sshChatAttachments!.withAdmission([ref], "queue_message", async () => {});
  const transcript = (id: string) =>
    [
      JSON.stringify({
        type: "session",
        id,
        cwd: resolve(project),
        timestamp: new Date().toISOString(),
      }),
      JSON.stringify({
        type: "message",
        id: "u1",
        message: { role: "user", content: [{ type: "text", text: "inspect attachment" }] },
      }),
    ].join("\n");
  await writeFile(hosted.sessionFile, transcript(bound.sessionId));
  await hosted.dispose();
  await rm(input);
  const stored = await registry.find(bound.sessionId);
  assert.equal(stored?.identity, identity);
  const other = buildRemoteWorkspaceIdentity(project, { ...target, host: "fixture-b" }),
    folder = join(nativeSessionsRoot, "--" + other.replace(/[\\/:]/gu, "-") + "--");
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "other.jsonl"), transcript("other"));
  const foreign = await registry.find("other");
  assert.ok(foreign);
  assert.notEqual(foreign.identity, identity);
  const reopened = await registry.create({
    sessionId: bound.sessionId,
    workspaceIdentity: identity,
    workspacePath: project,
    storedSession: stored!,
  });
  assert.equal((await reopened.sshChatAttachments!.read(ref.ref, 100)).toString(), "cold preview");
  await reopened.dispose();
  // 冷删除只有 sessionId，仍要回收同一 SSH 身份下已经接纳的本机副本。
  assert.equal(await registry.delete(bound.sessionId), true);
  await assert.rejects(reopened.sshChatAttachments!.read(ref.ref, 100));
  assert.ok(await registry.find("other"));
});
