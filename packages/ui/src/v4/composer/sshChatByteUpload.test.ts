import assert from "node:assert/strict";
import test from "node:test";
import type { PromptAttachmentStageParams } from "@picode/services";
import { PROTOCOL_V4_LIMITS } from "@picode/shared/picode-protocol-v4";
import { uploadSshChatFile } from "./sshChatByteUpload.js";

const target: Omit<PromptAttachmentStageParams, "localPath"> = {
  workspacePath: "/project",
  workspaceIdentity: "remote:ssh:fixture:22:tester:/project",
  remoteSessionId: "ssh",
  sessionId: "chat",
  operationId: "paste",
  fileName: "clip.png",
  mime: "image/png",
};

test("missing and oversized File sources fail before reserving or reading any bytes", async () => {
  const unexpected = async () => assert.fail("no reservation or upload expected");
  const service = { reserveSshUpload: unexpected };
  await assert.rejects(
    uploadSshChatFile(undefined, target, service, unexpected, {}),
    /invalidSource/,
  );
  const oversized = Object.defineProperties(new File([], target.fileName), {
    size: { value: PROTOCOL_V4_LIMITS.attachmentMaxBytes + 1 },
    arrayBuffer: { value: unexpected },
  });
  await assert.rejects(
    uploadSshChatFile(oversized, target, service, unexpected, {}),
    /payloadTooLarge/,
  );
});

test("a reserved File upload preserves the raw bytes and cannot return a desktop path", async () => {
  const bytes = Uint8Array.of(0, 255, 128, 0);
  const file = new File([bytes], target.fileName, { type: target.mime });
  const uploadId = "ssh-chat-" + "b".repeat(32);
  const service = {
    reserveSshUpload: async () => ({ kind: "reserved" as const, uploadId }),
  };
  const ref = "ssh-chat:" + "c".repeat(32);
  const result = await uploadSshChatFile(
    file,
    target,
    service,
    async (input, options) => {
      assert.equal(options?.uploadId, uploadId);
      assert.equal(input.sessionId, target.sessionId);
      assert.deepEqual(Buffer.from(input.dataBase64, "base64"), Buffer.from(bytes));
      return { ref };
    },
    {},
  );
  assert.deepEqual(result, {
    ref,
    fileName: target.fileName,
    mime: target.mime,
    bytes: bytes.length,
  });
  await assert.rejects(
    uploadSshChatFile(file, target, service, async () => ({ ref: "C:/clip.png" }), {}),
  );
});
