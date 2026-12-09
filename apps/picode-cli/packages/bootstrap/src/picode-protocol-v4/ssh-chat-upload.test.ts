import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import {
  v4AttachmentBeginParamsSchema,
  PROTOCOL_V4_LIMITS,
} from "@picode/shared/picode-protocol-v4";
import { AttachmentUploadRegistry } from "./attachment-upload-registry.js";

test("only a successful scoped V4 commit supplies original bytes to SSH preparation", async () => {
  const data = Buffer.from([0, 255, 0, 128]);
  const owner = {
    connectionId: "port",
    sessionId: "session",
    uploadId: "ssh-chat-" + "a".repeat(32),
  };
  const meta = {
    ...owner,
    fileName: "bits.zip",
    mime: "application/zip",
    totalChunks: 1,
    totalBytes: data.length,
    checksum: "sha256:" + createHash("sha256").update(data).digest("hex"),
  };
  let writes = 0;
  const reg = new AttachmentUploadRegistry({
    now: Date.now,
    putSessionAttachment: async (sessionId, input, upload) => {
      assert.equal(sessionId, owner.sessionId);
      assert.deepEqual(upload, { connectionId: "port", uploadId: owner.uploadId });
      assert.deepEqual(Buffer.from(input.bytes), data);
      writes++;
      return { ref: "ssh-chat:" + "b".repeat(32) };
    },
  });
  assert.equal(
    v4AttachmentBeginParamsSchema.safeParse({
      ...meta,
      totalBytes: PROTOCOL_V4_LIMITS.attachmentMaxBytes + 1,
    }).success,
    false,
  );
  reg.begin(v4AttachmentBeginParamsSchema.parse(meta));
  reg.chunk({ ...owner, chunkIndex: 0, dataBase64: Buffer.alloc(data.length).toString("base64") });
  await assert.rejects(reg.commit(owner), /checksumMismatch/);
  assert.equal(writes, 0);
  await reg.abort(owner);
  reg.begin(meta);
  reg.chunk({ ...owner, chunkIndex: 0, dataBase64: data.toString("base64") });
  await assert.rejects(reg.commit({ ...owner, connectionId: "other" }));
  assert.equal(writes, 0);
  const r = await reg.commit(owner);
  assert.deepEqual(await reg.commit(owner), r);
  assert.equal(writes, 1);
});
