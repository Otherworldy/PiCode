import { describe, expect, it } from "vitest";
import {
  NATIVE_PLUGIN_SESSION_DELETION_OUTCOMES,
  NATIVE_PLUGIN_SESSION_METADATA_WRITE_ACTIONS,
  NATIVE_PLUGIN_SESSION_METADATA_WRITE_LIMITS,
  PLUGIN_SESSION_METADATA_WRITE_ERROR_CODES,
  zcodeNativePluginSessionDeletionResultSchema,
  zcodeNativePluginSessionMetadataWriteFrameResultSchema,
  zcodeNativePluginSessionMetadataWriteParamsSchema,
  zcodeNativePluginSessionMetadataWriteResultSchema,
  zcodeProtocolMethods,
} from "./index.js";

/**
 * 私有 stdio 帧 `nativePlugin/writeSessionMetadata` 的 wire 契约（OpenSpec 3.2 的单会话写切片）。
 *
 * 帧承载 CLI 绑定的工作区、动作、实例冻结的会话目标、写绑定身份、本次手势的 commandId 与不透明载荷：
 * 没有能力集合、附件 ID 或插件自报的授权（后三者只由 Host 派生），因此载荷与插件都改不了写入目标。
 * 回执与列表帧的单条投影同形，只多出 `retryable`/`status`（没有重放位；去重归 CLI 的实例）。
 */

const session = {
  sessionId: "session-alpha",
  title: "标题",
  titleRevision: 3,
  unreadAt: 9,
  createdAt: 1,
  updatedAt: 2,
};

const renameParams = {
  workspace: { workspacePath: "/workspace/alpha", workspaceIdentity: "identity-alpha" },
  action: "session.rename" as const,
  sessionId: "session-alpha",
  binding: { bindingId: "binding:demo:7", generation: 3 },
  commandId: "command-1",
  input: { title: "新标题" },
};

describe("nativePlugin/writeSessionMetadata frame", () => {
  it("discriminates workspace creation without a session target and strictly validates its mode", () => {
    const create = {
      workspace: renameParams.workspace,
      binding: renameParams.binding,
      commandId: "create-1",
      action: "session.create",
    };
    for (const input of [{}, { mode: "plan" }]) {
      expect(zcodeNativePluginSessionMetadataWriteParamsSchema.parse({ ...create, input })).toEqual({
        ...create,
        input,
      });
    }
    for (const params of [
      { ...create, input: {}, sessionId: renameParams.sessionId },
      { ...create, input: {}, sessionId: undefined },
      { ...create, input: { mode: "unknown" } },
      { ...create, input: { title: "injected" } },
      { ...create, input: { sessionId: renameParams.sessionId } },
      { ...create, input: { workspacePath: "/workspace/beta" } },
      { ...create, input: null },
      { ...create, input: {}, action: "session.group" },
    ]) {
      expect(zcodeNativePluginSessionMetadataWriteParamsSchema.safeParse(params).success).toBe(false);
    }
    expect(NATIVE_PLUGIN_SESSION_METADATA_WRITE_ACTIONS).toContain("session.create");
  });

  it("is a private CLI→Host write method whose only target is the CLI-frozen session", () => {
    expect(zcodeProtocolMethods.nativePluginWriteSessionMetadata).toBe(
      "nativePlugin/writeSessionMetadata",
    );
    expect(zcodeNativePluginSessionMetadataWriteParamsSchema.parse(renameParams)).toEqual(
      renameParams,
    );
    expect(
      zcodeNativePluginSessionMetadataWriteParamsSchema.parse({
        ...renameParams,
        action: "session.unread",
        input: { expectedUnreadAt: 9, unread: false },
      }),
    ).toMatchObject({ action: "session.unread" });
    // 置顶/归档是同一形状的单会话写：载荷只有布尔字段，目标仍是帧里的冻结会话。
    expect(
      zcodeNativePluginSessionMetadataWriteParamsSchema.parse({
        ...renameParams,
        action: "session.pin",
        input: { pinned: true },
      }),
    ).toMatchObject({ action: "session.pin", input: { pinned: true } });
    expect(
      zcodeNativePluginSessionMetadataWriteParamsSchema.parse({
        ...renameParams,
        action: "session.archive",
        input: { archived: false },
      }),
    ).toMatchObject({ action: "session.archive", input: { archived: false } });
    // 删除已归档：同一帧、同一冻结目标，载荷只有确认勾选框。
    expect(
      zcodeNativePluginSessionMetadataWriteParamsSchema.parse({
        ...renameParams,
        action: "session.deleteArchived",
        input: { confirmDelete: true },
      }),
    ).toMatchObject({ action: "session.deleteArchived", input: { confirmDelete: true } });

    // 载荷不透明：会话/工作区字段留在 input 里也改不了寻址，帧层不复制适配器的白名单。
    expect(
      zcodeNativePluginSessionMetadataWriteParamsSchema.parse({
        ...renameParams,
        input: { sessionId: "session-other", title: "新标题", workspacePath: "/workspace/beta" },
      }),
    ).toMatchObject({ input: { sessionId: "session-other" } });
    // 绑定身份与目标都按 CLI 冻结的值解析：数字代次不转换、会话 ID 不裁剪成空串。
    expect(
      zcodeNativePluginSessionMetadataWriteParamsSchema.parse({
        ...renameParams,
        binding: { bindingId: "  binding:demo:7  ", generation: 1 },
        sessionId: "  session-alpha  ",
      }),
    ).toEqual({
      ...renameParams,
      binding: { bindingId: "binding:demo:7", generation: 1 },
      sessionId: "session-alpha",
    });

    for (const params of [
      null,
      [],
      // 能力集合、附件与插件自报的授权都不是这条帧的入参：顶层多一个字段就整帧拒绝。
      { ...renameParams, capabilities: ["session.rename"] },
      { ...renameParams, workspacePath: "/workspace/alpha" },
      { ...renameParams, attachmentId: "attachment-1" },
      { ...renameParams, bindingId: "binding-1" },
      { ...renameParams, generation: 3 },
      { ...renameParams, target: { sessionId: "session-alpha" } },
      // 目标与绑定身份都是必填：缺了就没有可写的那一行，也没有回执记忆的键。
      {
        workspace: renameParams.workspace,
        action: "session.rename",
        binding: renameParams.binding,
        commandId: "command-1",
        input: {},
      },
      { ...renameParams, sessionId: "  " },
      { ...renameParams, sessionId: 7 },
      {
        ...renameParams,
        sessionId: "s".repeat(NATIVE_PLUGIN_SESSION_METADATA_WRITE_LIMITS.maxSessionIdChars + 1),
      },
      { ...renameParams, binding: undefined },
      { ...renameParams, binding: { generation: 1 } },
      { ...renameParams, binding: { bindingId: "  ", generation: 1 } },
      { ...renameParams, binding: { bindingId: "binding:demo:7", generation: 0 } },
      { ...renameParams, binding: { bindingId: "binding:demo:7", generation: 1.5 } },
      {
        ...renameParams,
        binding: { bindingId: "binding:demo:7", generation: 1, pluginId: "demo" },
      },
      {
        ...renameParams,
        binding: {
          bindingId: "b".repeat(NATIVE_PLUGIN_SESSION_METADATA_WRITE_LIMITS.maxBindingIdChars + 1),
          generation: 1,
        },
      },
      { workspace: renameParams.workspace, action: "session.rename", input: {} },
      { workspace: {}, action: "session.rename", commandId: "command-1", input: {} },
      { workspace: { workspacePath: "  " }, action: "session.rename", commandId: "c", input: {} },
      // 动作白名单只放行本切片接入的单会话写。
      { ...renameParams, action: "session.create" },
      { ...renameParams, action: "session.group" },
      { ...renameParams, action: "session.list" },
      { ...renameParams, action: "unknown" },
      // commandId 是「同一手势的重发」的唯一口径：空值或超长都不接受。
      { ...renameParams, commandId: "  " },
      { ...renameParams, commandId: 7 },
      {
        ...renameParams,
        commandId: "x".repeat(NATIVE_PLUGIN_SESSION_METADATA_WRITE_LIMITS.maxCommandIdChars + 1),
      },
    ]) {
      expect(zcodeNativePluginSessionMetadataWriteParamsSchema.safeParse(params).success).toBe(
        false,
      );
    }
  });

  it("answers a bounded receipt with the projection the list frame already uses", () => {
    expect(
      zcodeNativePluginSessionMetadataWriteResultSchema.parse({
        status: "ok",
        retryable: false,
        session,
      }),
    ).toEqual({ status: "ok", retryable: false, session });
    // 已读 CAS 未命中：如实的 `stale` + 领域当前的 unreadAt，不是第二种「成功」。
    expect(
      zcodeNativePluginSessionMetadataWriteResultSchema.parse({
        status: "stale",
        retryable: false,
        session,
      }),
    ).toMatchObject({ status: "stale" });
    // 该行已被别处清除：`stale` 仍然成立，但没有当前 unreadAt 可带。
    const { unreadAt: _unreadAt, ...clearedSession } = session;
    expect(
      zcodeNativePluginSessionMetadataWriteResultSchema.parse({
        status: "stale",
        retryable: false,
        session: clearedSession,
      }),
    ).toEqual({ status: "stale", retryable: false, session: clearedSession });
    // 已派发但无法确认：只有稳定状态，不带会话数据，也不宣告重放。
    expect(
      zcodeNativePluginSessionMetadataWriteResultSchema.parse({
        status: "unknown",
        retryable: false,
      }),
    ).toEqual({ status: "unknown", retryable: false });

    for (const invalid of [
      { status: "ok", session },
      { status: "ok", retryable: false },
      // 回执没有「重放」位：去重归 CLI 的实例终态表。
      { status: "ok", retryable: false, replayed: false, session },
      { status: "unknown", retryable: false, replayed: false },
      { status: "unknown", retryable: false, session },
      // 回执不带路径、身份键、成员关系、删除或分页字段。
      {
        status: "ok",
        retryable: false,
        session: { ...session, workspacePath: "/workspace/alpha" },
      },
      {
        status: "ok",
        retryable: false,
        session: { ...session, pinned: true },
      },
      {
        status: "ok",
        retryable: false,
        session: { ...session, archived: true },
      },
      {
        status: "ok",
        retryable: false,
        session,
        deletion: { outcome: "deleted", sessionId: session.sessionId },
      },
      { status: "ok", retryable: false, session, page: {} },
      { status: "saved", retryable: false, session },
      { status: "ok", retryable: false, session: { ...session, titleRevision: -1 } },
      null,
    ]) {
      expect(zcodeNativePluginSessionMetadataWriteResultSchema.safeParse(invalid).success).toBe(
        false,
      );
    }
  });

  it("answers stable codes or a bare unavailable instead of domain text", () => {
    for (const status of ["rejected", "failed"] as const) {
      for (const code of PLUGIN_SESSION_METADATA_WRITE_ERROR_CODES) {
        expect(
          zcodeNativePluginSessionMetadataWriteResultSchema.parse({
            status,
            retryable: false,
            code,
          }),
        ).toEqual({ status, retryable: false, code });
      }
    }
    expect(
      zcodeNativePluginSessionMetadataWriteResultSchema.parse({ status: "unavailable" }),
    ).toEqual({ status: "unavailable" });

    for (const invalid of [
      { status: "unavailable", code: "invalid-input" },
      { status: "rejected", retryable: false },
      { status: "rejected", retryable: false, code: "list_failed" },
      { status: "rejected", retryable: true, code: "gesture-missing" },
      { status: "failed", code: "task-service-failed", message: "boom" },
      // `unknown` 不是适配器码：它没有稳定码，只说明终态未确认。
      { status: "unknown", retryable: false, code: "task-service-failed" },
      { status: "unknown", retryable: true },
      // 元数据回执不产生 conflict：越界状态只在删除已归档那一支结果上成立。
      { status: "conflict", retryable: false, code: "task-state-conflict" },
      { status: "available" },
    ]) {
      expect(zcodeNativePluginSessionMetadataWriteResultSchema.safeParse(invalid).success).toBe(
        false,
      );
    }
  });

  it("advertises only the wired metadata write actions", () => {
    expect(NATIVE_PLUGIN_SESSION_METADATA_WRITE_ACTIONS).toEqual([
      "session.create",
      "session.rename",
      "session.unread",
      "session.pin",
      "session.archive",
      "session.deleteArchived",
    ]);
    // 标题上限与领域/列表投影同值：CLI 用它做早退校验，Host 仍按领域上限复核。
    expect(NATIVE_PLUGIN_SESSION_METADATA_WRITE_LIMITS.maxTitleChars).toBe(200);
    expect(PLUGIN_SESSION_METADATA_WRITE_ERROR_CODES).toEqual([
      "unknown-action",
      "invalid-target",
      "invalid-input",
      "gesture-missing",
      "task-state-conflict",
      "plugin_capability_unsupported",
      "task-service-failed",
    ]);
  });

  it("answers a separate strict deletion result without session metadata", () => {
    expect(NATIVE_PLUGIN_SESSION_DELETION_OUTCOMES).toEqual(["deleted", "conflict", "failed"]);
    // 删除成功：只有删除投影，没有标题、时间戳或列表成员关系。
    expect(
      zcodeNativePluginSessionDeletionResultSchema.parse({
        status: "deleted",
        retryable: true,
        deletion: { sessionId: "session-alpha", outcome: "deleted" },
      }),
    ).toEqual({
      status: "deleted",
      retryable: true,
      deletion: { sessionId: "session-alpha", outcome: "deleted" },
    });
    // 目标已恢复：受归档 guard 保护的空操作，会话与历史都保留。
    expect(
      zcodeNativePluginSessionDeletionResultSchema.parse({
        status: "conflict",
        retryable: true,
        code: "task-state-conflict",
        deletion: { sessionId: "session-alpha", outcome: "conflict" },
      }),
    ).toMatchObject({ code: "task-state-conflict", status: "conflict" });
    expect(
      zcodeNativePluginSessionDeletionResultSchema.parse({
        status: "failed",
        retryable: true,
        code: "task-service-failed",
        deletion: { sessionId: "session-alpha", outcome: "failed" },
      }),
    ).toMatchObject({ status: "failed" });
    // 未进入领域与终态不明仍不可重发。
    expect(
      zcodeNativePluginSessionDeletionResultSchema.parse({
        status: "rejected",
        retryable: false,
        code: "invalid-input",
      }),
    ).toMatchObject({ status: "rejected" });
    expect(
      zcodeNativePluginSessionDeletionResultSchema.parse({ status: "unknown", retryable: false }),
    ).toEqual({ status: "unknown", retryable: false });
    expect(zcodeNativePluginSessionDeletionResultSchema.parse({ status: "unavailable" })).toEqual({
      status: "unavailable",
    });

    for (const invalid of [
      // 删除成功不带会话元数据：那一行已经不在了，不能靠回执猜标题或时间戳。
      {
        status: "deleted",
        retryable: true,
        deletion: { sessionId: "session-alpha", outcome: "deleted" },
        session,
      },
      {
        status: "deleted",
        retryable: true,
        deletion: { sessionId: "session-alpha", outcome: "deleted" },
        workspacePath: "/workspace/alpha",
      },
      // 删除结果与回执状态必须一致：outcome 不能自相矛盾。
      {
        status: "deleted",
        retryable: true,
        deletion: { sessionId: "session-alpha", outcome: "conflict" },
      },
      {
        status: "conflict",
        retryable: true,
        code: "task-service-failed",
        deletion: { sessionId: "session-alpha", outcome: "conflict" },
      },
      // 没有删除投影就不是删除结果；越界 outcome 也不接受。
      { status: "deleted", retryable: true },
      { status: "conflict", retryable: true, code: "task-state-conflict" },
      {
        status: "failed",
        retryable: true,
        code: "task-service-failed",
        deletion: { sessionId: "session-alpha", outcome: "skipped" },
      },
      {
        status: "deleted",
        retryable: true,
        deletion: { sessionId: "  ", outcome: "deleted" },
      },
      // 归档 guard 让重发安全，但 `unknown` 不宣告可重试。
      { status: "unknown", retryable: true },
      null,
    ]) {
      expect(zcodeNativePluginSessionDeletionResultSchema.safeParse(invalid).success).toBe(false);
    }
  });

  it("keeps the frame result a strict union of the receipt and deletion branches", () => {
    for (const valid of [
      { status: "ok", retryable: false, session },
      { status: "rejected", retryable: false, code: "invalid-input" },
      { status: "unknown", retryable: false },
      { status: "unavailable" },
      {
        status: "deleted",
        retryable: true,
        deletion: { sessionId: "session-alpha", outcome: "deleted" },
      },
      {
        status: "conflict",
        retryable: true,
        code: "task-state-conflict",
        deletion: { sessionId: "session-alpha", outcome: "conflict" },
      },
    ]) {
      expect(zcodeNativePluginSessionMetadataWriteFrameResultSchema.safeParse(valid).success).toBe(
        true,
      );
    }
    for (const invalid of [
      // 两个分支都不接受对方的多余字段：没有「既带元数据又带删除」的回执。
      { status: "ok", retryable: true, session },
      {
        status: "deleted",
        retryable: true,
        session,
        deletion: { sessionId: "session-alpha", outcome: "deleted" },
      },
      { status: "conflict", retryable: false, code: "task-state-conflict" },
      { status: "deleted", retryable: false },
      null,
    ]) {
      expect(
        zcodeNativePluginSessionMetadataWriteFrameResultSchema.safeParse(invalid).success,
      ).toBe(false);
    }
  });
});
