import type { ZCodeNativePluginPanelResult, ZCodeNativePluginPanelTarget } from "@picode/shared";
import { describe, expect, it } from "vitest";
import {
  closeNativePluginPanelRunner,
  createNativePluginPanelCommandId,
  invokeNativePluginPanelRunner,
  NATIVE_PLUGIN_PANEL_FAILED_INVOKE,
  NATIVE_PLUGIN_PANEL_STALE_INVOKE,
  selectNativePluginPanelAllowedActions,
  type NativePluginPanelRunnerInstance,
  type NativePluginPanelRunnerPort,
} from "./panelRunner.js";

const openTarget: ZCodeNativePluginPanelTarget = {
  remoteSessionId: undefined,
  sessionId: "session-a",
  operation: { contributionId: "deploy", kind: "open", pluginId: "sample" },
  workspaceIdentity: "/work/panel-identity",
  workspacePath: "/work/panel",
};

function createPort(
  handler: (target: ZCodeNativePluginPanelTarget) => Promise<ZCodeNativePluginPanelResult>,
): { calls: ZCodeNativePluginPanelTarget[]; port: NativePluginPanelRunnerPort } {
  const calls: ZCodeNativePluginPanelTarget[] = [];
  return {
    calls,
    port: {
      zcodeAgentService: {
        requestNativePluginSessionPanel: (target) => {
          calls.push(target);
          return handler(target);
        },
      },
    },
  };
}

function createInstance(port: NativePluginPanelRunnerPort): NativePluginPanelRunnerInstance {
  return { instanceId: "instance-1", port, target: openTarget };
}

/** 宿主的回执带本次命令的 ID；只有对得上的回执才能交付。 */
function replyWith(
  outcome: "error" | "ok" | "rejected",
  code?: string,
): (target: ZCodeNativePluginPanelTarget) => Promise<ZCodeNativePluginPanelResult> {
  return (target) =>
    Promise.resolve({
      ...(code === undefined ? {} : { code }),
      commandId: target.operation.kind === "invoke" ? target.operation.commandId : "command",
      outcome,
      status: "invoked",
    });
}

describe("原生插件面板动作授权集合", () => {
  it("静态面板没有任何可触发动作", () => {
    expect(selectNativePluginPanelAllowedActions({ actionIds: ["refresh"], runner: null })).toEqual(
      [],
    );
  });

  it("只把声明过且本次授权的动作交给渲染器", () => {
    expect(
      selectNativePluginPanelAllowedActions({
        actionIds: ["deploy", "refresh"],
        runner: { enabledActionIds: ["deploy", "forged"], instanceId: "instance-1" },
      }),
    ).toEqual(["deploy"]);
  });
});

describe("原生插件面板命令 ID", () => {
  it("每次手势都给出新的 ID，且满足协议长度上限", () => {
    const ids = new Set(Array.from({ length: 32 }, () => createNativePluginPanelCommandId()));
    expect(ids.size).toBe(32);
    for (const id of ids) {
      expect(id.length).toBeGreaterThan(0);
      expect(id.length).toBeLessThanOrEqual(256);
    }
  });
});

describe("原生插件面板一次调用", () => {
  it("沿用打开时的目标与实例，只替换 operation", async () => {
    const { calls, port } = createPort(replyWith("ok"));
    const result = await invokeNativePluginPanelRunner({
      actionId: "deploy",
      input: { branch: "main", count: 2, dryRun: true },
      instance: createInstance(port),
      isCurrent: () => true,
    });

    expect(calls).toHaveLength(1);
    const [target] = calls;
    expect(target).toMatchObject({
      remoteSessionId: undefined,
      sessionId: "session-a",
      workspaceIdentity: "/work/panel-identity",
      workspacePath: "/work/panel",
    });
    expect(target?.operation).toMatchObject({
      actionId: "deploy",
      input: { branch: "main", count: 2, dryRun: true },
      instanceId: "instance-1",
      kind: "invoke",
    });
    // 回执只映射成终态与稳定 code，写动作一律不可重试。
    expect(result).toEqual({ retryable: false, status: "ok" });
  });

  it("失败与拒绝回执保留稳定错误码且不重试", async () => {
    const failed = createPort(replyWith("error", "plugin_action_failed"));
    const rejected = createPort(replyWith("rejected", "plugin_action_rejected"));

    await expect(
      invokeNativePluginPanelRunner({
        actionId: "deploy",
        instance: createInstance(failed.port),
        isCurrent: () => true,
      }),
    ).resolves.toEqual({ code: "plugin_action_failed", retryable: false, status: "error" });
    await expect(
      invokeNativePluginPanelRunner({
        actionId: "deploy",
        instance: createInstance(rejected.port),
        isCurrent: () => true,
      }),
    ).resolves.toEqual({ code: "plugin_action_rejected", retryable: false, status: "rejected" });
  });

  it("回执的 commandId 对不上本次命令时按失效处理，不再发第二次", async () => {
    const { calls, port } = createPort(() =>
      Promise.resolve({ commandId: "other-command", outcome: "ok", status: "invoked" }),
    );
    await expect(
      invokeNativePluginPanelRunner({
        actionId: "deploy",
        instance: createInstance(port),
        isCurrent: () => true,
      }),
    ).resolves.toBe(NATIVE_PLUGIN_PANEL_STALE_INVOKE);
    expect(calls).toHaveLength(1);
  });

  it("句柄已被替换时不交付回执，也不重放", async () => {
    const { calls, port } = createPort(replyWith("ok"));
    await expect(
      invokeNativePluginPanelRunner({
        actionId: "deploy",
        instance: createInstance(port),
        isCurrent: (instanceId) => instanceId !== "instance-1",
      }),
    ).resolves.toBe(NATIVE_PLUGIN_PANEL_STALE_INVOKE);
    expect(calls).toHaveLength(1);
  });

  it("端口没有交付回执时返回稳定错误码", async () => {
    const { port } = createPort(() => Promise.reject(new Error("attachment closed")));
    await expect(
      invokeNativePluginPanelRunner({
        actionId: "deploy",
        instance: createInstance(port),
        isCurrent: () => true,
      }),
    ).resolves.toBe(NATIVE_PLUGIN_PANEL_FAILED_INVOKE);
  });

  it("关闭只带实例句柄，端口已换代时静默失败", async () => {
    const { calls, port } = createPort(() => Promise.reject(new Error("port gone")));
    closeNativePluginPanelRunner(createInstance(port));
    await Promise.resolve();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ sessionId: "session-a", workspacePath: "/work/panel" });
    expect(calls[0]?.operation).toEqual({ instanceId: "instance-1", kind: "close" });
  });
});
