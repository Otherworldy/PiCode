import { describe, expect, it } from "vitest";
import {
  NATIVE_PLUGIN_SESSION_LIST_LIMITS,
  PLUGIN_SESSION_LIST_ERROR_CODES,
  zcodeNativePluginSessionListParamsSchema,
  zcodeNativePluginSessionListResultSchema,
  zcodeNativePluginSessionListPageSchema,
  zcodeNativePluginSessionSummarySchema,
  zcodeProtocolMethods,
} from "./index.js";

/**
 * 私有 stdio 帧 `nativePlugin/readSessionList` 的 wire 契约（OpenSpec 3.2 的会话列表读面）。
 *
 * 帧承载 CLI 绑定工作区与不透明载荷：工作区只用于与 Host 已托管工作区比对，载荷白名单属于
 * 宿主适配器。投影只含会话元数据与分页位置，不含路径、身份键、正文或隐藏状态。
 */

const item = {
  sessionId: "session-alpha",
  title: "标题",
  titleRevision: 3,
  unreadAt: 9,
  createdAt: 1,
  updatedAt: 2,
};

const page = {
  kind: "timeline" as const,
  items: [item],
  total: 1,
  offset: 0,
  hasMore: false,
};

describe("nativePlugin/readSessionList frame", () => {
  it("is a private CLI→Host method carrying the bound workspace and an opaque payload", () => {
    expect(zcodeProtocolMethods.nativePluginReadSessionList).toBe("nativePlugin/readSessionList");
    expect(
      zcodeNativePluginSessionListParamsSchema.parse({
        workspace: {
          workspacePath: "/workspace/alpha",
          workspaceIdentity: "remote::/workspace/alpha",
        },
        input: { limit: 10 },
      }),
    ).toEqual({
      workspace: {
        workspacePath: "/workspace/alpha",
        workspaceIdentity: "remote::/workspace/alpha",
      },
      input: { limit: 10 },
    });
    // payload 不透明：字段白名单属于宿主适配器，这里不复制它的规则。
    expect(
      zcodeNativePluginSessionListParamsSchema.parse({
        workspace: { workspacePath: "/w" },
        input: { kind: "unknown-kind", offset: -1 },
      }),
    ).toEqual({ workspace: { workspacePath: "/w" }, input: { kind: "unknown-kind", offset: -1 } });
    for (const params of [
      { input: {} },
      { workspace: {} },
      { workspace: { workspacePath: "" }, input: {} },
      { workspace: { workspacePath: "/w" }, input: {}, attachmentId: "attachment-1" },
      { workspace: { workspacePath: "/w", workspaceKey: "/w" }, input: {} },
      { workspace: { workspacePath: "/w" }, sessionId: "session-1", input: {} },
      null,
      [],
    ]) {
      expect(zcodeNativePluginSessionListParamsSchema.safeParse(params).success).toBe(false);
    }
  });

  it("projects session metadata without paths, identities or hidden membership", () => {
    expect(zcodeNativePluginSessionSummarySchema.parse(item)).toEqual(item);
    expect(
      zcodeNativePluginSessionSummarySchema.parse({
        sessionId: "session-beta",
        title: "",
        createdAt: 0,
        updatedAt: 0,
      }),
    ).toEqual({ sessionId: "session-beta", title: "", createdAt: 0, updatedAt: 0 });

    for (const invalid of [
      // 路径、身份键、trace 与成员关系都不在这份投影里：多一个字段就整帧拒绝。
      { ...item, workspacePath: "/workspace/alpha" },
      { ...item, workspaceIdentity: "remote::/workspace/alpha" },
      { ...item, workspaceKey: "/workspace/alpha" },
      { ...item, traceId: "trace-1" },
      { ...item, pinned: true },
      { ...item, archived: false },
      { ...item, mode: "build" },
      { ...item, sessionId: "" },
      { ...item, sessionId: "x".repeat(NATIVE_PLUGIN_SESSION_LIST_LIMITS.maxSessionIdChars + 1) },
      { ...item, title: "x".repeat(NATIVE_PLUGIN_SESSION_LIST_LIMITS.maxTitleChars + 1) },
      { ...item, titleRevision: -1 },
      { ...item, unreadAt: 1.5 },
      { ...item, createdAt: undefined },
      { ...item, updatedAt: "2" },
    ]) {
      expect(zcodeNativePluginSessionSummarySchema.safeParse(invalid).success).toBe(false);
    }
  });

  it("keeps the page position and the bounded delivery self-consistent", () => {
    expect(zcodeNativePluginSessionListPageSchema.parse(page)).toEqual(page);
    expect(
      zcodeNativePluginSessionListPageSchema.parse({ ...page, items: [], offset: 3 }),
    ).toMatchObject({ offset: 3, hasMore: false, items: [] });
    expect(
      zcodeNativePluginSessionListPageSchema.parse({
        kind: "archived",
        items: [item],
        total: 101,
        offset: 100,
        hasMore: false,
      }),
    ).toMatchObject({ offset: 100, hasMore: false });

    for (const invalid of [
      // hasMore / nextOffset 必须与 offset + items 吻合：不自洽的页是宿主映射 bug。
      { ...page, hasMore: true },
      { ...page, nextOffset: 1 },
      { ...page, hasMore: true, nextOffset: 2 },
      { ...page, total: 0 },
      { ...page, offset: -1 },
      { ...page, kind: "all" },
      { ...page, kind: undefined },
      { ...page, items: undefined },
      // 一页不超过单次交付上限。
      {
        ...page,
        items: Array.from({ length: NATIVE_PLUGIN_SESSION_LIST_LIMITS.maxItems + 1 }, () => item),
        total: NATIVE_PLUGIN_SESSION_LIST_LIMITS.maxItems + 1,
        offset: 0,
        hasMore: false,
      },
    ]) {
      expect(zcodeNativePluginSessionListPageSchema.safeParse(invalid).success).toBe(false);
    }

    // 下一页位置由本次页尾推导，宿主不另外编游标。
    expect(
      zcodeNativePluginSessionListPageSchema.parse({
        kind: "timeline",
        items: [item],
        total: 3,
        offset: 0,
        hasMore: true,
        nextOffset: 1,
      }),
    ).toMatchObject({ hasMore: true, nextOffset: 1 });
  });

  it("answers with a bounded page, a stable code or a bare unavailable", () => {
    expect(
      zcodeNativePluginSessionListResultSchema.parse({ status: "available", view: page }),
    ).toEqual({
      status: "available",
      view: page,
    });
    expect(zcodeNativePluginSessionListResultSchema.parse({ status: "unavailable" })).toEqual({
      status: "unavailable",
    });
    for (const code of PLUGIN_SESSION_LIST_ERROR_CODES) {
      expect(zcodeNativePluginSessionListResultSchema.parse({ status: "failed", code })).toEqual({
        status: "failed",
        code,
      });
    }

    for (const invalid of [
      { status: "available" },
      { status: "unavailable", view: page },
      { status: "available", view: { ...page, items: [{ ...item, workspacePath: "/secret" }] } },
      { status: "failed", code: "task-service-failed" },
      { status: "failed" },
      { status: "ok", view: page },
      null,
    ]) {
      expect(zcodeNativePluginSessionListResultSchema.safeParse(invalid).success).toBe(false);
    }
  });
});
