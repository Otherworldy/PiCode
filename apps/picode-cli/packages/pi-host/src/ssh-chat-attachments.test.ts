import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { SshChatAttachments, type SshChatRemoteFiles } from "./ssh-chat-attachments.js";
const binding = {
  version: 1 as const,
  connectionId: "port",
  sessionId: "s1",
  workspaceIdentity: "ssh-target",
  remoteSessionId: "r1",
};

async function fixture(t: { after: (fn: () => Promise<void>) => void }) {
  const root = await mkdtemp(
    join(process.platform === "win32" ? "D:/tmp" : tmpdir(), "picode-ssh-chat-"),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const other = join(root, "remote");
  await mkdir(other);
  let uploads = 0;
  const remote: SshChatRemoteFiles = {
    async put(key, name, path) {
      uploads++;
      const dest = join(other, key + name);
      await writeFile(dest, await readFile(path), { flag: "wx" });
      return dest;
    },
    async remove(key, name) {
      await rm(join(other, key + name), { force: true });
    },
  };
  const open = (sessionId = binding.sessionId) =>
    new SshChatAttachments(root, binding.workspaceIdentity, sessionId, remote);
  return { root, remote, owner: open(), open, uploads: () => uploads };
}

test("source stat decides SSH delivery, not the picker's reported size", async (t) => {
  const f = await fixture(t);
  for (const [fileName, mime, size, stage] of [
    ["pic.png", "image/png", 10, false],
    ["empty.txt", "text/plain", 0, false],
    ["short.log", "text/plain", 65536, false],
    ["long.log", "text/plain", 65537, true],
    ["pack.zip", "application/zip", 128, true],
  ] as const) {
    const localPath = join(f.root, fileName),
      bytes = Buffer.alloc(size, 65);
    await writeFile(localPath, bytes);
    const prev = f.uploads();
    const res = await f.owner.request({
      ...binding,
      action: "path",
      operationId: fileName.replace(".", "-"),
      fileName,
      mime,
      localPath,
    });
    assert.equal(res.kind, "ssh-chat-v1");
    if (res.kind !== "ssh-chat-v1") throw Error();
    assert.equal(res.bytes, size);
    assert.equal(f.uploads() - prev, stage ? 1 : 0);
    await rm(localPath);
    const item = await f.owner.resolve(res);
    if (stage) assert.deepEqual(await readFile(item.sshChat!.toolPath!), bytes);
    assert.deepEqual(await f.owner.read(res.ref, size), bytes);
    await assert.rejects(f.open("s2").resolve(res));
  }
  await assert.rejects(
    f.owner.request({
      ...binding,
      action: "path",
      operationId: "missing",
      fileName: "gone",
      mime: "text/plain",
      localPath: join(f.root, "gone"),
    }),
  );
});

test("verified bytes require the reservation on the same port; binary survives both routes", async (t) => {
  const f = await fixture(t);
  const bytes = Buffer.from([80, 75, 0, 255, 1]),
    fileName = "archive.zip",
    mime = "application/zip";
  const req = { ...binding, action: "reserve" as const, operationId: "op1", fileName, mime };
  const grant = await f.owner.request(req);
  if (grant.kind !== "reserved") throw Error();
  const body = { fileName, mime, bytes };
  await assert.rejects(f.owner.commitBytes("other", grant.uploadId, body));
  const first = await f.owner.commitBytes(binding.connectionId, grant.uploadId, body);
  assert.deepEqual(await f.owner.read(first.ref, 5), bytes);
  assert.equal(
    (await f.owner.commitBytes(binding.connectionId, grant.uploadId, body)).ref,
    first.ref,
  );
  const localPath = join(f.root, fileName);
  await writeFile(localPath, bytes);
  const disk = await f.owner.request({ ...req, operationId: "disk", action: "path", localPath });
  if (disk.kind !== "ssh-chat-v1") throw Error();
  assert.deepEqual(await f.owner.read(disk.ref, 5), bytes);
  assert.equal(f.uploads(), 2);
});
