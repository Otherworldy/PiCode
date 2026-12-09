import { describe, expect, it } from "vitest";
import { sshChatPreparedSchema, sshChatRequestSchema } from "./ssh-chat-attachment.js";
const target = {
  connectionId: "host-port",
  sessionId: "chat",
  operationId: "operation",
  remoteSessionId: "remote",
  workspaceIdentity: "identity",
  version: 1,
};
describe("desktop SSH attachment protocol", () => {
  it("requires a complete owner and an explicit supported request", () => {
    const req = {
      ...target,
      action: "path",
      localPath: "/chosen/path",
      mime: "image/png",
      fileName: "pic.png",
    };
    expect(sshChatRequestSchema.safeParse(req).success).toBe(true);
    for (const change of [
      { action: "unknown" },
      { connectionId: "" },
      { version: 2 },
      { sessionId: "" },
      { fileName: "../pic.png" },
      { remoteSessionId: undefined },
      { targetHost: "other" },
    ]) {
      expect(sshChatRequestSchema.safeParse({ ...req, ...change }).success).toBe(false);
    }
    expect(
      sshChatPreparedSchema.safeParse({ ...req, ref: "/desktop/path", staged: true }).success,
    ).toBe(false);
  });
});
