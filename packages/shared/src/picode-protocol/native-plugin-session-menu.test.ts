import { expect, it } from "vitest";
import {
  zcodeNativePluginSessionMenuRequestSchema,
  zcodeNativePluginSessionMenuReplySchema,
} from "./native-plugin-session-menu.js";

const target = { sessionId: "task", workspacePath: "/shared", workspaceIdentity: "one" };
const list = { version: 1, kind: "list", target };

it("validates the separate session-menu verbs and rejects client-supplied authority", () => {
  expect(zcodeNativePluginSessionMenuRequestSchema.safeParse(list).success).toBe(true);
  for (const raw of [
    { ...list, version: 2 },
    { ...list, attachmentId: "foreign" },
    { ...list, target: { ...target, workspaceKey: "/shared" } },
    { ...list, kind: "open-own-installed-details", actionHandle: "123" },
    { ...list, kind: "activate", actionHandle: "123", pluginId: "other" },
  ])
    expect(zcodeNativePluginSessionMenuRequestSchema.safeParse(raw).success).toBe(false);
  expect(
    zcodeNativePluginSessionMenuReplySchema.safeParse({
      kind: "details",
      pluginId: "one",
      installIdentity: "a".repeat(64),
      content: "private",
    }).success,
  ).toBe(false);
});
