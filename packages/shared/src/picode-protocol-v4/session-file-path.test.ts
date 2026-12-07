import { describe, expect, it } from "vitest";
import {
  v4ConversationSessionFilePathParamsSchema,
  v4ConversationSessionFilePathResultSchema,
} from "./transport.js";

describe("conversation session file path protocol", () => {
  it("accepts only a scoped session lookup request", () => {
    expect(
      v4ConversationSessionFilePathParamsSchema.parse({
        sessionId: "session-1",
        workspaceIdentity: "D:/work",
      }),
    ).toEqual({ sessionId: "session-1", workspaceIdentity: "D:/work" });
    expect(() =>
      v4ConversationSessionFilePathParamsSchema.parse({ sessionId: "session-1" }),
    ).toThrow();
  });

  it("represents an unavailable path explicitly", () => {
    expect(v4ConversationSessionFilePathResultSchema.parse({ path: null, exists: false })).toEqual({
      path: null,
      exists: false,
    });
    expect(() =>
      v4ConversationSessionFilePathResultSchema.parse({ path: "D:/session.jsonl", exists: false }),
    ).toThrow();
  });
});
