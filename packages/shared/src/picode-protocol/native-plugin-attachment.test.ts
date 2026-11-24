import { describe, expect, it } from "vitest";
import {
  zcodeNativePluginAttachmentParamsSchema,
  zcodeNativePluginAttachmentResultSchema,
  zcodeProtocolMethods,
} from "./index.js";

const workspace = { workspacePath: "/workspace", workspaceKey: "/workspace" };
const attach = {
  action: "attach",
  attachmentId: "attachment-1",
  clientKind: "desktop",
  connectionGeneration: 3,
  workspace,
};
const detach = {
  action: "detach",
  attachmentId: "attachment-1",
  connectionGeneration: 3,
  workspace,
};

describe("native plugin client attachment protocol", () => {
  it("is a private Host→CLI method with host-selected identity", () => {
    expect(zcodeProtocolMethods.nativePluginAttachment).toBe("nativePlugin/attachment");
    expect(zcodeNativePluginAttachmentParamsSchema.parse(attach)).toEqual(attach);
    expect(zcodeNativePluginAttachmentParamsSchema.parse(detach)).toEqual(detach);
    for (const kind of ["desktop", "mobile", "web"] as const) {
      const parsed = zcodeNativePluginAttachmentParamsSchema.parse({ ...attach, clientKind: kind });
      expect(parsed.action === "attach" && parsed.clientKind).toBe(kind);
    }
  });

  it.each([
    // 载荷不能自带 principal：多一个字段就整帧拒绝。
    { ...attach, hostId: "other-host" },
    { ...attach, principal: "renderer" },
    { ...attach, profile: "web-remote-replayable" },
    { ...attach, workspaceKey: "/workspace" },
    { ...attach, clientKind: "terminal" },
    { ...attach, attachmentId: "  " },
    { ...attach, connectionGeneration: 0 },
    { ...attach, connectionGeneration: 1.5 },
    { ...attach, workspace: { ...workspace, sessionId: "unexpected" } },
    { ...attach, workspace: undefined },
    { ...detach, workspace: undefined },
    { ...detach, clientKind: "desktop" },
    { ...detach, connectionGeneration: -1 },
    { action: "detach" },
    { ...attach, action: "unknown" },
  ])("rejects malformed payload %#", (params) => {
    expect(zcodeNativePluginAttachmentParamsSchema.safeParse(params).success).toBe(false);
  });

  it("answers only with an acknowledgement or a bounded error code", () => {
    expect(zcodeNativePluginAttachmentResultSchema.parse({ status: "ok" })).toEqual({
      status: "ok",
    });
    // attach 成功回执可以交付本 Host 标识；旧 CLI 不带它是合法的（向后兼容）。
    expect(
      zcodeNativePluginAttachmentResultSchema.parse({ status: "ok", hostId: "host-1" }),
    ).toEqual({ status: "ok", hostId: "host-1" });
    for (const code of [
      "unsupported-scope",
      "stale-generation",
      "invalid-operation",
      "attachment-failed",
    ]) {
      expect(zcodeNativePluginAttachmentResultSchema.parse({ status: "error", code })).toEqual({
        status: "error",
        code,
      });
    }
    for (const result of [
      { status: "ok", attachmentId: "leak" },
      { status: "ok", hostId: "  " },
      { status: "ok", hostId: 7 },
      { status: "error" },
      { status: "error", code: "unknown" },
      { status: "error", code: "unsupported-scope", message: "raw" },
    ]) {
      expect(zcodeNativePluginAttachmentResultSchema.safeParse(result).success).toBe(false);
    }
  });
});
