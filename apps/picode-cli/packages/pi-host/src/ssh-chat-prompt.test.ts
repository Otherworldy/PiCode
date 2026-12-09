import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fixture, noisyPng, text, urls, TIMEOUT } from "../test/fixtures/image-pipeline.js";
import { CommandBridge } from "./command-bridge.js";
import { HostQueue } from "./host-queue.js";
import { SshChatAttachments } from "./ssh-chat-attachments.js";

test(
  "one queued mixed SSH message survives source removal, lost acknowledgement and reopening",
  TIMEOUT,
  async (t) => {
    const f = await fixture(t, [], false),
      port = await f.factory();
    const binding = {
      version: 1 as const,
      connectionId: "desktop",
      workspaceIdentity: "remote:ssh:fixture:22:user:/project",
      remoteSessionId: "logical",
      sessionId: "conversation",
    };
    const src = join(f.dir, "input"),
      dest = join(f.dir, "tools");
    await Promise.all([mkdir(src), mkdir(dest)]);
    const blobs = new Map<string, Buffer>(),
      copies: string[] = [];
    const newOwner = () =>
      new SshChatAttachments(f.dir, binding.workspaceIdentity, binding.sessionId, {
        async put(key, name, path) {
          const bytes = await readFile(path);
          await writeFile(join(dest, key), bytes, { flag: "wx" });
          copies.push(name);
          return "/remote/staged/" + key;
        },
        async remove(key) {
          await rm(join(dest, key), { force: true });
        },
      });
    const owner = newOwner();
    const png = await noisyPng(48, 32, "blue");
    const files = [
      ["pixel.png", "image/png", png],
      ["small.txt", "text/plain", Buffer.from("small:first\nsmall:last")],
      ["long.log", "text/plain", Buffer.from("L".repeat(65536) + "Z")],
      ["bytes.zip", "application/zip", Buffer.from([80, 75, 3, 4, 0, 255, 128])],
    ] as const;
    const refs = [];
    for (const [fileName, mime, data] of files) {
      const localPath = join(src, fileName);
      await writeFile(localPath, data);
      const r = await owner.request({
        ...binding,
        action: "path",
        operationId: fileName.replace(".", "-"),
        localPath,
        fileName,
        mime,
      });
      assert.ok(r.kind === "ssh-chat-v1");
      refs.push({ ref: r.ref, mime, fileName, bytes: r.bytes });
      blobs.set(fileName, data);
    }
    const q = new HostQueue();
    const bridge = (o: SshChatAttachments, queue: HostQueue) =>
      new CommandBridge(port, queue, undefined, undefined, undefined, undefined, undefined, o);
    const queued = await bridge(owner, q).admitSend({
      text: "Inspect mixed files",
      delivery: "queue",
      streaming: false,
      commandId: "cmd",
      clientId: "desktop",
      attachments: refs,
    });
    assert.equal(queued.kind, "queued");
    // 断线关闭原端口，清草稿两次；随后只从持久化引用恢复，不接触原文件或重复上传。
    await rm(src, { recursive: true });
    for (const [fileName] of files)
      for (let i = 0; i < 2; i++)
        await owner.request({
          ...binding,
          action: "release",
          operationId: fileName.replace(".", "-"),
        });
    await owner.dispose();
    const item = q.snapshot().items[0]!;
    assert.deepEqual(item.attachments, refs);
    const reopened = newOwner(),
      restored = new HostQueue();
    restored.enqueue(JSON.parse(JSON.stringify(item)));
    const next = bridge(reopened, restored);
    assert.equal(await next.drainNext(), true);
    await port.waitTurn?.();
    assert.equal(await next.drainNext(), false);
    assert.deepEqual(copies, ["long.log", "bytes.zip"]);
    assert.equal(f.bodies.length, 1);
    const body = f.bodies[0]!,
      user = body.messages.filter((m) => m.role === "user");
    assert.equal(user.length, 1);
    assert.deepEqual(urls(body), ["data:image/png;base64," + png.toString("base64")]);
    const prompt = text(user[0]!.content);
    assert.ok(prompt.includes("small:first\nsmall:last"));
    assert.ok(prompt.includes("L".repeat(65536) + "\n[truncated, full file: /remote/staged/"));
    assert.ok(!prompt.includes("L".repeat(65536) + "Z"));
    assert.ok(!prompt.includes(src) && !prompt.includes(f.dir));
    const paths = [...prompt.matchAll(/\/remote\/staged\/([a-f0-9]{64})/gu)].map((m) => m[1]!);
    assert.equal(paths.length, 2);
    const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
    for (const [i, name] of copies.entries())
      assert.equal(sha(await readFile(join(dest, paths[i]!))), sha(blobs.get(name)!));
    assert.deepEqual(await reopened.read(refs[0]!.ref, png.length), png);
    await assert.rejects(reopened.resolve({ ref: "ssh-chat:fake" }));
    await assert.rejects(reopened.resolve({ ref: "ssh-chat:" + "f".repeat(32) }));
    await reopened.removeSession();
    await assert.rejects(reopened.read(refs[0]!.ref, png.length));
  },
);
