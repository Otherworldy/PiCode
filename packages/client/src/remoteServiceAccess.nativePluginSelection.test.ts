import { PLUGIN_PLATFORM_SELECTION_CHANNEL_COMMANDS, ServiceChannels } from "@picode/shared";
import type { IChannelClient } from "@picode/rpc";
import { expect, it, vi } from "vitest";
import { RemoteServiceAccess } from "./remoteServiceAccess.js";

const ticketId = "A".repeat(43);
const workspace = { workspaceKey: "/repo", workspacePath: "/repo" } as const;
const instance = { instanceId: "page-instance-a", pluginId: "plugin-a", surface: "page" } as const;
const ticket = { expiresAt: 1_700_000_000_000, source: "workspace", ticketId } as const;
const reference = {
  displayName: "index.ts",
  referenceId: "workspace-ref-0001",
  source: "workspace",
} as const;

function fixture() {
  const call = vi.fn(async () => ({ status: "issued", ticket }) as unknown);
  const getChannel = vi.fn(() => ({ call }));
  return { call, getChannel, channelClient: { getChannel } as unknown as IChannelClient };
}

it("does not probe the selection channel on connections without a local attachment", () => {
  const { channelClient, getChannel } = fixture();
  expect(new RemoteServiceAccess(channelClient).nativePluginPlatformSelectionService).toBeUndefined();
  expect(getChannel).not.toHaveBeenCalledWith(ServiceChannels.NativePluginPlatformSelection);
});

it("sends only workspace, instance handle and the handover frame", async () => {
  const { call, channelClient, getChannel } = fixture();
  const service = new RemoteServiceAccess(channelClient, { nativePluginPlatformSelection: true })
    .nativePluginPlatformSelectionService!;
  expect(getChannel).toHaveBeenCalledWith(ServiceChannels.NativePluginPlatformSelection);

  // 附件、连接代次、客户端类别、来源与绑定身份都不是调用方字段：多写即整帧拒绝。
  for (const forged of [
    { instance, workspace, hostId: "forged" },
    { instance, workspace, source: "client-device" },
    { instance: { ...instance, bindingId: "forged" }, workspace },
    { instance, workspace: { workspacePath: "/repo" } },
  ]) {
    await expect(service.ticket(forged as never)).rejects.toThrow("Plugin file selection is not available");
  }
  expect(call).not.toHaveBeenCalled();

  await expect(service.ticket({ instance, workspace })).resolves.toEqual({
    status: "issued",
    ticket,
  });
  expect(call).toHaveBeenCalledExactlyOnceWith(PLUGIN_PLATFORM_SELECTION_CHANNEL_COMMANDS.ticket, {
    instance,
    workspace,
  });
});

it("validates both the handover request and the shared receipt", async () => {
  const { call, channelClient } = fixture();
  const service = new RemoteServiceAccess(channelClient, {
    nativePluginPlatformSelection: true,
  }).nativePluginPlatformSelectionService!;
  const request = {
    request: { selection: { path: "/repo/src/index.ts", source: "workspace" as const }, ticketId },
    workspace,
  };

  await expect(
    service.handover({ ...request, request: { ...request.request, workspaceKey: "/repo" } } as never),
  ).rejects.toThrow("Plugin file selection is not available");
  expect(call).not.toHaveBeenCalled();

  call.mockResolvedValueOnce({
    intent: "select-file",
    reference,
    status: "selected",
  } as unknown);
  await expect(service.handover(request)).resolves.toEqual({
    intent: "select-file",
    reference,
    status: "selected",
  });
  expect(call).toHaveBeenCalledExactlyOnceWith(
    PLUGIN_PLATFORM_SELECTION_CHANNEL_COMMANDS.handover,
    request,
  );

  // 回执形状不合约时丢弃，不编造「已选中」。
  call.mockResolvedValueOnce({ detail: "/repo/src/index.ts", status: "selected" } as unknown);
  await expect(service.handover(request)).rejects.toThrow("Plugin file selection is not available");
});

it("only accepts a strict open request and a resolved result for the requested workspace reference", async () => {
  const { call, channelClient } = fixture();
  const service = new RemoteServiceAccess(channelClient, { nativePluginPlatformSelection: true })
    .nativePluginPlatformSelectionService!;
  const request = { instance, workspace, referenceId: reference.referenceId };
  const { open } = service;
  if (!open) throw new Error("Native plugin open proxy is missing");
  await expect(open({ ...request, path: "/repo/file.txt" } as never)).rejects.toThrow();
  expect(call).not.toHaveBeenCalled();

  const resolved = { status: "resolved", reference, path: "/repo/index.ts", workspaceRoot: "/repo" };
  call.mockResolvedValueOnce(resolved);
  await expect(open(request)).resolves.toEqual(resolved);
  expect(call).toHaveBeenCalledExactlyOnceWith(PLUGIN_PLATFORM_SELECTION_CHANNEL_COMMANDS.open, request);

  for (const invalid of [
    { ...resolved, reference: { ...reference, referenceId: "different-ref-0001" } },
    { ...resolved, reference: { ...reference, source: "client-device" } },
    { ...resolved, path: "/".padEnd(4_097, "a") },
    { ...resolved, detail: "extra" },
    { status: "rejected", reason: "unknown-reason" },
  ]) {
    call.mockResolvedValueOnce(invalid);
    await expect(open(request)).rejects.toThrow();
  }

  const unavailable = { status: "unavailable", reason: "workspace-host-requires-desktop-client" };
  call.mockResolvedValueOnce(unavailable);
  await expect(open(request)).resolves.toEqual(unavailable);
  const rejected = { status: "rejected", reason: "reference-expired" };
  call.mockResolvedValueOnce(rejected);
  await expect(open(request)).resolves.toEqual(rejected);
});
