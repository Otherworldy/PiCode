import { describe, expect, it } from "vitest";
import { decisionAnswerSchema, pluginDecisionReplySchema } from "./native-plugin-decision.js";
import { zcodeNativePluginGuiTargetSchema } from "./native-plugin-gui.js";

describe("existing plugin answer contracts", () => {
  it("round-trips submitted scalar form values including false, zero and empty text", () => {
    const request = {
      kind: "resolveInteraction",
      workspace: { workspacePath: "/workspace/demo" },
      pluginId: "form@local",
      sessionId: "s",
      interactionId: "i",
      outcome: "submitted",
      values: { enabled: false, count: 0, note: "" },
    };
    expect(zcodeNativePluginGuiTargetSchema.parse(request)).toEqual(request);
    const { values: _, ...rest } = request;
    const cancelled = { ...rest, outcome: "cancelled" };
    expect(zcodeNativePluginGuiTargetSchema.parse(cancelled)).toEqual(cancelled);
  });

  it("keeps a durable choice versioned and does not accept inline answer data", () => {
    const answer = {
      decisionRef: "pd_68fa15e5-9048-4e54-92ef-476482e71c1f",
      contentVersion: "v2",
      optionId: "review",
    };
    expect(decisionAnswerSchema.parse(answer)).toEqual(answer);
    expect(decisionAnswerSchema.safeParse({ ...answer, text: "user note" }).success).toBe(false);
    expect(decisionAnswerSchema.safeParse({ ...answer, images: [] }).success).toBe(false);
    const reply = { kind: "settled", item: {
      decisionRef: answer.decisionRef, businessKey: "review", contentVersion: "v2",
      summary: "Review this change", state: "answered", selected: "review",
      options: [{ id: "review", label: "Review" }, { id: "skip", label: "Skip" }],
      receiptId: "4180070d-bccb-4ae3-a079-20bc5d6a2407",
    } };
    expect(pluginDecisionReplySchema.parse(reply)).toEqual(reply);
  });
});
