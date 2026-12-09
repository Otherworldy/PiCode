import { it, expect, vi } from "vitest";
import { requestSshChatAttachment } from "./sshChatAttachmentClient.js";
const frame = {
  version: 1,
  connectionId: "connection",
  sessionId: "session",
  workspaceIdentity: "ssh",
  remoteSessionId: "r",
  operationId: "op",
  action: "release",
} as const;
it("does not send a private frame to old CLI runtimes", async () => {
  const request = vi.fn().mockResolvedValue({});
  await expect(requestSshChatAttachment({ request }, frame)).rejects.toThrow("sshChatUnsupported");
  expect(request).toHaveBeenCalledTimes(1);
});
it("negotiates once per actual stdio client before issuing the scoped operation", async () => {
  const request = vi
      .fn()
      .mockResolvedValueOnce({ sshChatAttachments: 1 })
      .mockResolvedValue({ kind: "released" }),
    client = { request };
  await requestSshChatAttachment(client, frame);
  await requestSshChatAttachment(client, frame);
  expect(request.mock.calls.map((x) => x[0])).toEqual([
    "runtime/capabilities",
    "host/sshChatAttachment",
    "host/sshChatAttachment",
  ]);
});
