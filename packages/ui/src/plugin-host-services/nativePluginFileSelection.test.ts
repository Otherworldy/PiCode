import { describe, expect, it, vi } from "vitest";
import { PLUGIN_PLATFORM_SELECTION_MAX_BYTES } from "@picode/shared";
import { executeNativePluginFileSelection } from "./nativePluginFileSelection.js";

const workspace = { workspacePath: "D:/workspace", workspaceKey: "D:/workspace" };
const instance = { pluginId: "probe", instanceId: "a".repeat(43), surface: "page" } as const;
const ticketId = "b".repeat(43);

function fixture() {
  const outcome = {
    intent: "select-file",
    status: "selected",
    reference: { source: "client-device", displayName: "demo.txt", referenceId: "c".repeat(43) },
  } as const;
  const service = {
    ticket: vi.fn().mockResolvedValue({
      status: "issued",
      ticket: { ticketId, source: "client-device", expiresAt: Date.now() + 60_000 },
    }),
    handover: vi.fn().mockResolvedValue(outcome),
  };
  const file = {
    name: "demo.txt",
    size: 2,
    arrayBuffer: vi.fn(async () => new Uint8Array([1, 2]).buffer),
  };
  return {
    outcome,
    file,
    input: {
      service,
      workspace,
      instance,
      clientKind: "mobile" as const,
      trusted: true,
      isCurrent: vi.fn(() => true),
      selectClientFile: vi.fn().mockResolvedValue(file),
    },
  };
}

describe("原生插件文件选择", () => {
  it("在点击内打开手机选择框，授权后才读一次并交接", async () => {
    const { input, file, outcome } = fixture();
    const pending = executeNativePluginFileSelection(input);
    expect(input.selectClientFile).toHaveBeenCalledOnce();
    expect(file.arrayBuffer).not.toHaveBeenCalled();
    expect(await pending).toEqual(outcome);
    expect(input.service.ticket).toHaveBeenCalledExactlyOnceWith({ workspace, instance });
    expect(input.service.ticket.mock.invocationCallOrder[0]).toBeLessThan(
      file.arrayBuffer.mock.invocationCallOrder[0]!,
    );
    expect(input.service.handover).toHaveBeenCalledExactlyOnceWith({
      workspace,
      request: {
        ticketId,
        selection: {
          source: "client-device",
          displayName: "demo.txt",
          contentLength: 2,
          base64: "AQI=",
        },
      },
    });
  });

  it("拒绝脚本点击，取消选择不上交", async () => {
    const { input } = fixture();
    expect(await executeNativePluginFileSelection({ ...input, trusted: false })).toMatchObject({
      status: "rejected",
      reason: "gesture-missing",
    });
    expect(input.selectClientFile).not.toHaveBeenCalled();
    input.selectClientFile.mockResolvedValue(null);
    expect(await executeNativePluginFileSelection(input)).toMatchObject({
      status: "cancelled",
      stage: "selection",
    });
    expect(input.service.ticket).not.toHaveBeenCalled();
  });

  it("跳过超限文件，并丢弃选择框打开期间关闭的实例", async () => {
    const { input, file } = fixture();
    file.size = PLUGIN_PLATFORM_SELECTION_MAX_BYTES + 1;
    expect(await executeNativePluginFileSelection(input)).toMatchObject({
      status: "failed",
      reason: "file-handover-failed",
    });
    file.size = 2;
    input.isCurrent.mockReturnValueOnce(true).mockReturnValue(false);
    expect(await executeNativePluginFileSelection(input)).toMatchObject({ status: "rejected" });
    expect(input.service.ticket).not.toHaveBeenCalled();
    expect(file.arrayBuffer).not.toHaveBeenCalled();
  });

  it("桌面只在私有交接里传递选中路径，保留 Host 拒绝原因", async () => {
    const { input } = fixture();
    input.service.ticket.mockResolvedValue({
      status: "issued",
      ticket: { ticketId, source: "workspace", expiresAt: Date.now() + 60_000 },
    });
    const failure = {
      intent: "select-file",
      status: "rejected",
      reason: "reference-scope-mismatch",
    };
    input.service.handover.mockResolvedValue(failure);
    const path = "D:/workspace/demo.txt";
    expect(
      await executeNativePluginFileSelection({
        ...input,
        clientKind: "desktop",
        selectWorkspaceFile: async () => path,
      }),
    ).toEqual(failure);
    expect(input.selectClientFile).not.toHaveBeenCalled();
    expect(input.service.handover).toHaveBeenCalledExactlyOnceWith({
      workspace,
      request: { ticketId, selection: { source: "workspace", path } },
    });
  });
});
