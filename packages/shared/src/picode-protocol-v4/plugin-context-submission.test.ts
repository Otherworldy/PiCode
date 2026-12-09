import { describe, expect, it } from "vitest";
import { z } from "zod";
import { parseForwardedSendText, parseForwardedCreateSession } from "./forward-prompt.js";
import { parseCommandEnvelope } from "./command.js";
describe("versioned plugin-context text", () => {
  it("old string-only clients reject; new hosts preserve plain text and bounded tickets", () => {
    const base = { commandId: "cmd", clientId: "c", sessionId: "s", issuedAt: 1 },
      receipt = "d60abe42-b0ae-4055-8174-79005f60e481";
    const wire = { format: "plugin-context-v1", text: "unchanged", receipts: [receipt] };
    expect(z.string().safeParse(wire).success).toBe(false);
    for (const type of ["createSession", "sendText"]) {
      const payload =
        type === "sendText" ? { text: wire } : { workspaceId: "w", firstInput: { text: wire } };
      const r = parseCommandEnvelope({ ...base, type, payload });
      expect(r.ok).toBe(true);
      if (r.ok) {
        const p = r.envelope.payload as { firstInput?: unknown };
        expect(p.firstInput ?? p).toEqual({ text: "unchanged", pluginContextReceipts: [receipt] });
      }
    }
    expect(parseForwardedSendText({ text: wire })).toEqual({ text: wire });
    expect(parseForwardedCreateSession({ workspaceId: "w", firstInput: { text: wire } })).toEqual({
      workspaceId: "w",
      firstInput: { text: wire },
    });
    expect(() =>
      parseForwardedSendText({ text: "bare", pluginContextReceipts: [receipt] }),
    ).toThrow();
    for (const invalid of [
      { ...wire, receipts: [] },
      { ...wire, receipts: [receipt, receipt] },
      { ...wire, format: "v2" },
      { ...wire, pluginId: "override" },
    ])
      expect(
        parseCommandEnvelope({ ...base, type: "sendText", payload: { text: invalid } }).ok,
      ).toBe(false);
  });
});
