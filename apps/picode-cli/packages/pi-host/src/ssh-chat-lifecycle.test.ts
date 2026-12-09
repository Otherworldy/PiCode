import assert from "node:assert/strict";
import { mkdtemp, rm, readFile, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { test } from "node:test";
import { PROTOCOL_V4_LIMITS as limits } from "@picode/shared/picode-protocol-v4";
import { SshChatAssets, nonceOf } from "./ssh-chat-assets.js";
import { SshChatAttachments } from "./ssh-chat-attachments.js";

test("removal during copy never publishes; failed admission is reversible, accepted references outlive cleanup", async (t) => {
  const root = await mkdtemp(
    join(process.platform === "win32" ? "D:/tmp" : tmpdir(), "picode-ssh-life-"),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const binding = {
    version: 1 as const,
    workspaceIdentity: "remote:ssh:a:22:u:/work",
    remoteSessionId: "r",
    connectionId: "p",
    sessionId: "s",
  };
  const started = Promise.withResolvers<void>(),
    remoteBytes = new Map<string, Buffer>();
  let interrupted = true;
  const remote = {
    async put(key: string, _n: string, path: string, _b: number, signal: AbortSignal) {
      started.resolve();
      if (interrupted)
        await new Promise<void>((_, reject) =>
          signal.addEventListener("abort", () => reject(Error("cancelled")), { once: true }),
        );
      remoteBytes.set(key, await readFile(path));
      return "/tools/" + key;
    },
    async remove(key: string) {
      remoteBytes.delete(key);
    },
  };
  const owner = new SshChatAttachments(root, binding.workspaceIdentity, binding.sessionId, remote);
  const assets = new SshChatAssets(root, binding.workspaceIdentity, binding.sessionId, remote);
  const localPath = join(root, "test.zip");
  await writeFile(localPath, "original");
  const prepare = async (id: string) => {
    const r = await owner.request({
      ...binding,
      action: "path",
      operationId: id,
      fileName: "test.zip",
      mime: "application/zip",
      localPath,
    });
    assert.ok(r.kind === "ssh-chat-v1");
    return r;
  };
  const release = (id: string) => owner.request({ ...binding, operationId: id, action: "release" });
  const copy = assert.rejects(prepare("cancel"));
  await started.promise;
  await release("cancel");
  await copy;
  assert.equal(remoteBytes.size, 0);
  assert.equal(owner.hasDrafts, false);
  interrupted = false;
  const failed = await prepare("rollback");
  await assert.rejects(
    owner.withAdmission([failed], "queue_x", async () => {
      throw Error("ledger unavailable");
    }),
  );
  await release("rollback");
  await assert.rejects(owner.resolve(failed));
  const accepted = await prepare("accepted"),
    orphan = await prepare("orphan");
  await owner.withAdmission([accepted], "queue_ok", async () => {});
  const old = new Date(Date.now() - limits.attachmentUnreferencedTtlMs - 1000);
  for (const r of [accepted, orphan])
    await utimes(dirname(assets.payload(nonceOf(r.ref))), old, old);
  await assets.sweep(false, new Set([nonceOf(orphan.ref)]));
  assert.equal(remoteBytes.size, 2);
  // 旧端口未接纳的准备不能在另一 owner 上变成有效引用，不能依靠异步 sweep 的时序挡住发送。
  const recovered = new SshChatAttachments(
    root,
    binding.workspaceIdentity,
    binding.sessionId,
    remote,
  );
  let admitted = false;
  await assert.rejects(
    recovered.withAdmission([orphan], "queue_stale", async () => {
      admitted = true;
    }),
    /sshChatNotPrepared/,
  );
  assert.equal(admitted, false);
  await assert.rejects(recovered.resolve(orphan), /sshChatNotPrepared/);
  assert.equal((await recovered.read(accepted.ref, 100)).toString(), "original");
  // 新 owner 没有旧端口的活动操作；只有未接纳、已过期的孤儿可删。
  await assets.sweep(false, new Set());
  assert.equal(remoteBytes.size, 1);
  await assert.rejects(owner.resolve(orphan));
  await release("accepted");
  await release("accepted");
  assert.equal((await owner.read(accepted.ref, 100)).toString(), "original");
  await owner.removeSession();
  assert.equal(remoteBytes.size, 0);
  assert.equal(await readFile(localPath, "utf8"), "original");
});
