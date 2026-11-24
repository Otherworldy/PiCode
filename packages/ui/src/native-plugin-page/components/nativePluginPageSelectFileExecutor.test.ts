import { describe, expect, it, vi } from "vitest";
import {
  pluginPlatformSelectionTicketRequestSchema,
  type IPlatformService,
  type PluginPlatformSelectionHandoverRequest,
  type PluginPlatformSelectionTicketOutcome,
  type PluginPlatformSelectionTicketRequest,
  type PluginScopedPlatformIntentResult,
} from "@picode/shared";
import { buildNativePluginPageSelectFileExecutor } from "./nativePluginPageSelectFileExecutor.js";

const instance = {
  contributionId: "board",
  entry: "app/index.html",
  generation: 1,
  instanceId: "pg-1",
  pluginId: "acme.tools",
  token: "a".repeat(43),
};
const workspace = { workspaceIdentity: "identity-1", workspacePath: "D:/workspace" };

function service() {
  return {
    handover: vi.fn(
      async (
        _request: PluginPlatformSelectionHandoverRequest,
      ): Promise<PluginScopedPlatformIntentResult> => ({
        intent: "select-file",
        reason: "file-handover-failed",
        status: "failed",
      }),
    ),
    ticket: vi.fn(
      async (
        _request: PluginPlatformSelectionTicketRequest,
      ): Promise<PluginPlatformSelectionTicketOutcome> => ({
        reason: "not-authorized",
        status: "rejected",
      }),
    ),
  };
}

function platform(overrides: Partial<IPlatformService> = {}): IPlatformService {
  return {
    canSelectFilePath: true,
    selectFile: async () => null,
    ...overrides,
  } as unknown as IPlatformService;
}

describe("原生插件页 select-file 执行器接线", () => {
  it("只在 open 投影宣告后接线；其它情况不注入", () => {
    const selection = service();
    expect(
      buildNativePluginPageSelectFileExecutor({
        instance,
        platform: platform(),
        selectionService: selection,
        workspace,
      }),
    ).toBeUndefined();
    expect(
      buildNativePluginPageSelectFileExecutor({
        instance: { ...instance, scopedPlatformIntents: ["select-file"] },
        platform: null,
        selectionService: selection,
        workspace,
      }),
    ).toBeUndefined();
    expect(
      buildNativePluginPageSelectFileExecutor({
        instance: { ...instance, scopedPlatformIntents: ["select-file"] },
        platform: platform(),
        selectionService: undefined,
        workspace,
      }),
    ).toBeUndefined();
  });

  it("桌面经系统选择框把选中路径交给私有交接，工作区键由客户端补全", async () => {
    const selection = service();
    const executor = buildNativePluginPageSelectFileExecutor({
      instance: { ...instance, scopedPlatformIntents: ["select-file"] },
      platform: platform({ selectFile: async () => "D:/workspace/demo.txt" }),
      selectionService: selection,
      workspace,
    });
    expect(executor).toBeTypeOf("function");
    // 票据被拒时适配器按 client-not-paired 结算：这里只验证接线传了哪份工作区与实例句柄。
    await expect(
      executor?.({ isCurrent: () => true, requestId: "req-1", trusted: true }),
    ).resolves.toMatchObject({ intent: "select-file", status: "rejected" });
    expect(selection.ticket).toHaveBeenCalledExactlyOnceWith({
      instance: { instanceId: instance.instanceId, pluginId: instance.pluginId, surface: "page" },
      workspace: {
        workspaceIdentity: "identity-1",
        workspaceKey: "identity-1",
        workspacePath: "D:/workspace",
      },
    });
    // 客户端补全的工作区键必须能通过共享票据 schema（Host 侧严格解析同一份形状）。
    const request = selection.ticket.mock.calls[0]?.[0];
    expect(pluginPlatformSelectionTicketRequestSchema.safeParse(request).success).toBe(true);
    expect(selection.handover).not.toHaveBeenCalled();
  });

  it("配对手机在本机选文件；取消时不申请票据", async () => {
    const selection = service();
    const executor = buildNativePluginPageSelectFileExecutor({
      instance: { ...instance, scopedPlatformIntents: ["select-file"] },
      platform: platform({ canSelectFilePath: false }),
      selectionService: selection,
      workspace,
    });
    await expect(
      executor?.({ isCurrent: () => true, requestId: "req-1", trusted: true }),
    ).resolves.toEqual({ intent: "select-file", stage: "selection", status: "cancelled" });
    expect(selection.ticket).not.toHaveBeenCalled();
  });
});
