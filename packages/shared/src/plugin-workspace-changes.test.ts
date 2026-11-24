import { describe, expect, it } from "vitest";
import {
  NATIVE_PLUGIN_WORKSPACE_CHANGES_LIMITS,
  ZCODE_NATIVE_PLUGIN_WORKSPACE_CHANGE_EVENTS,
  ZCODE_NATIVE_PLUGIN_WORKSPACE_CHANGE_DEFAULT_EVENT,
  ZCODE_NATIVE_PLUGIN_WORKSPACE_CHANGES_UNAVAILABLE,
  zcodeNativePluginWorkspaceChangesParamsSchema,
  zcodeNativePluginWorkspaceChangesResultSchema,
} from "./plugin-workspace-changes.js";

/**
 * 私有 stdio 帧 `nativePlugin/workspaceChanges` 的 wire 契约。
 *
 * 帧只有两件事：CLI 绑定当前工作区的 identity/path，以及这次要做的 `step`。结果要么是订阅编号、
 * 一次**合并且无路径**的失效、等待窗口到期、订阅已释放，要么是「不可用」；多一个字段、越界的
 * 编号或序号都按协议错误拒绝，不能伪装成事实。
 */

const workspace = { workspacePath: "/workspace/project", workspaceIdentity: "local:project" };

describe("nativePlugin/workspaceChanges frame", () => {
  it("accepts the three steps and keeps the workspace block narrow", () => {
    expect(
      zcodeNativePluginWorkspaceChangesParamsSchema.parse({ step: "subscribe", workspace }),
    ).toEqual({ step: "subscribe", workspace });
    expect(
      zcodeNativePluginWorkspaceChangesParamsSchema.parse({
        step: "next",
        workspace: { workspacePath: "/workspace/project" },
        subscriptionId: "wc-1",
      }),
    ).toEqual({
      step: "next",
      workspace: { workspacePath: "/workspace/project" },
      subscriptionId: "wc-1",
    });
    expect(
      zcodeNativePluginWorkspaceChangesParamsSchema.parse({
        step: "release",
        workspace,
        subscriptionId: "wc-1",
      }),
    ).toEqual({ step: "release", workspace, subscriptionId: "wc-1" });
  });

  it("rejects unknown steps, host identity fields and malformed workspace refs", () => {
    const invalidParams: unknown[] = [
      undefined,
      null,
      [],
      {},
      { step: "watch", workspace },
      { step: "subscribe" },
      { step: "subscribe", workspace: {} },
      // 多一个自报身份字段就整帧无效：key 由 Host 自己派生，remoteSessionId 不是本帧的概念。
      { step: "subscribe", workspace: { ...workspace, workspaceKey: "local:project" } },
      { step: "subscribe", workspace: { ...workspace, remoteSessionId: "remote-1" } },
      { step: "subscribe", workspace: { workspacePath: " " } },
      { step: "subscribe", workspace, extra: true },
      // next/release 必须带 Host 签发的编号。
      { step: "next", workspace },
      { step: "release", workspace },
      { step: "next", workspace, subscriptionId: "" },
      { step: "next", workspace, subscriptionId: "wc 1" },
      { step: "next", workspace, subscriptionId: "w".repeat(65) },
      { step: "next", workspace, subscriptionId: 1 },
    ];
    for (const params of invalidParams) {
      expect(zcodeNativePluginWorkspaceChangesParamsSchema.safeParse(params).success).toBe(false);
    }
  });

  it("carries one typed event id and keeps the legacy default", () => {
    // 事件 ID 是闭合枚举：只有这四个工作区级失效，不接任意字符串。
    expect(ZCODE_NATIVE_PLUGIN_WORKSPACE_CHANGE_EVENTS).toEqual([
      "workspace.changed",
      "workspace.todos.changed",
      "workspace.automations.changed",
      "projects.changed",
    ]);
    expect(ZCODE_NATIVE_PLUGIN_WORKSPACE_CHANGE_DEFAULT_EVENT).toBe("workspace.changed");

    for (const event of ZCODE_NATIVE_PLUGIN_WORKSPACE_CHANGE_EVENTS) {
      expect(
        zcodeNativePluginWorkspaceChangesParamsSchema.parse({
          step: "subscribe",
          workspace,
          event,
        }),
      ).toEqual({ step: "subscribe", workspace, event });
    }
    // 旧帧没有事件字段：按默认的 `workspace.changed` 解释，不改变 4.3 的语义。
    expect(
      zcodeNativePluginWorkspaceChangesParamsSchema.parse({ step: "subscribe", workspace }),
    ).toEqual({ step: "subscribe", workspace });

    const rejected: unknown[] = [
      { step: "subscribe", workspace, event: "workspace.files.changed" },
      { step: "subscribe", workspace, event: "todos.changed" },
      // 目录事件没有无前缀别名：ID 只在闭合枚举里。
      { step: "subscribe", workspace, event: "project.changed" },
      { step: "subscribe", workspace, event: "" },
      { step: "subscribe", workspace, event: 1 },
      { step: "next", workspace, subscriptionId: "wc-1", event: "workspace.unknown.changed" },
      { step: "release", workspace, subscriptionId: "wc-1", event: null },
    ];
    for (const params of rejected) {
      expect(zcodeNativePluginWorkspaceChangesParamsSchema.safeParse(params).success).toBe(false);
    }
  });

  it("publishes exactly the five bounded results", () => {
    const accepted = [
      { status: "subscribed", subscriptionId: "wc-1" },
      { status: "changed", revision: 1 },
      { status: "idle" },
      { status: "released" },
      { status: "unavailable" },
    ];
    for (const result of accepted) {
      expect(zcodeNativePluginWorkspaceChangesResultSchema.parse(result)).toEqual(result);
    }
    const rejected: unknown[] = [
      {},
      { status: "changed" },
      { status: "changed", revision: 0 },
      { status: "changed", revision: 1.5 },
      { status: "changed", revision: Number.MAX_SAFE_INTEGER + 1 },
      { status: "changed", revision: 2, changedPath: "/workspace/project/a.ts" },
      { status: "changed", revision: 2, workspaceKey: "local:project" },
      { status: "subscribed" },
      { status: "subscribed", subscriptionId: "" },
      { status: "subscribed", subscriptionId: "w".repeat(65) },
      { status: "idle", revision: 1 },
      { status: "released", subscriptionId: "wc-1" },
      { status: "unavailable", code: "untrusted-client" },
      { status: "error" },
    ];
    for (const result of rejected) {
      expect(zcodeNativePluginWorkspaceChangesResultSchema.safeParse(result).success).toBe(false);
    }
  });

  it("carries no path, file value or content in any delivered event", () => {
    // 交付物的字段集合就是边界：失效只有一格序号。
    const changed = zcodeNativePluginWorkspaceChangesResultSchema.parse({
      status: "changed",
      revision: 7,
    });
    expect(Object.keys(changed)).toEqual(["status", "revision"]);
    expect(JSON.stringify(changed)).not.toContain("/workspace");
    expect(JSON.stringify(ZCODE_NATIVE_PLUGIN_WORKSPACE_CHANGES_UNAVAILABLE)).not.toContain(
      "/workspace",
    );
  });

  it("bounds the parked receive window", () => {
    expect(NATIVE_PLUGIN_WORKSPACE_CHANGES_LIMITS.holdMs).toBeGreaterThan(0);
    expect(NATIVE_PLUGIN_WORKSPACE_CHANGES_LIMITS.holdMs).toBeLessThan(60_000);
    expect(NATIVE_PLUGIN_WORKSPACE_CHANGES_LIMITS.maxSubscriptionIdChars).toBe(64);
  });
});
