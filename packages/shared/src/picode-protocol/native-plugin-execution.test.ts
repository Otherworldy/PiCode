import { describe, expect, it, vi } from "vitest";
import {
  parsePluginExecutionRequest,
  pluginExecutionReplySchema,
  pluginExecutionKeyWindow,
} from "./native-plugin-execution.js";
import { parseCommandEnvelope } from "../picode-protocol-v4/index.js";
const key = "019b76da-a800-7111-8111-111111111111",
  sessionRef = "ps_04bcb911-2c50-4305-86ee-a11257474455",
  executionRef = "px_87cd3741-5745-4d52-b673-3396ac49759f";
describe("plugin execution v1 boundary", () => {
  it("uses independent access and never accepts identity, paths or naked ids", () => {
    const submit = { version: 1, op: "submit", key, sessionRef, text: "Review" },
      grant = vi.fn(() => true);
    for (const extra of [
      { workspacePath: "/a" },
      { sessionId: "s" },
      { pluginId: "p" },
      { commandId: "cmd" },
      { executionRef },
      { sessionRef: sessionRef.slice(3) },
      { text: "界".repeat(6000) },
    ])
      expect(parsePluginExecutionRequest({ ...submit, ...extra }, grant)).toEqual({
        error: "invalid_request",
      });
    expect(grant).not.toHaveBeenCalled();
    expect(parsePluginExecutionRequest({ ...submit, version: 2 }, grant)).toEqual({
      error: "unsupported_version",
    });
    expect(parsePluginExecutionRequest(submit, () => false)).toEqual({ error: "not_granted" });
    expect(parsePluginExecutionRequest(submit, grant)).toEqual({ request: submit });
    expect(grant).toHaveBeenCalledWith("session.execution.submit");
    for (const op of ["get", "cancel"])
      expect(
        parsePluginExecutionRequest(
          { version: 1, op, executionRef },
          (c) => c === "session.execution.read",
        ),
      ).toHaveProperty(op === "get" ? "request" : "error");
  });
  it("direct V4 send/create never accepts plugin-supplied execution attribution", () => {
    const base = { commandId: "c", clientId: "i", issuedAt: 1 },
      input = { text: "body", executionRef };
    for (const envelope of [
      { type: "sendText", sessionId: "s", payload: input },
      {
        type: "createSession",
        sessionId: null,
        payload: { workspaceId: "work", firstInput: input },
      },
    ])
      expect(parseCommandEnvelope({ ...base, ...envelope }).ok).toBe(false);
  });
  it("rejects unbounded waits, arbitrary results and cross-kind references; original keys expire even without an index", () => {
    const grant = () => true;
    expect(
      parsePluginExecutionRequest(
        { version: 1, op: "wait", executionRef, after: 0, timeoutMs: 15001 },
        grant,
      ),
    ).toEqual({ error: "invalid_request" });
    expect(
      parsePluginExecutionRequest({ version: 1, op: "result", resultRef: executionRef }, grant),
    ).toEqual({ error: "invalid_request" });
    expect(
      pluginExecutionReplySchema.safeParse({ kind: "output", text: "ok", sessionId: "s" }).success,
    ).toBe(false);
    const time = parseInt(key.replaceAll("-", "").slice(0, 12), 16);
    expect(pluginExecutionKeyWindow(key, time)).toEqual({ expiresAt: time + 86_400_000 });
    expect(pluginExecutionKeyWindow(key, time + 86_400_000)).toEqual({ error: "expired" });
    expect(pluginExecutionKeyWindow(key, time - 60_001)).toEqual({ error: "invalid_request" });
  });
});
