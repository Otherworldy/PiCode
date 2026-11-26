import { ServiceChannels } from "@picode/shared";
import type { IChannelClient } from "@picode/rpc";
import { expect, it, vi } from "vitest";
import { RemoteServiceAccess } from "./remoteServiceAccess.js";

const list = { kind: "list", workspace: { workspacePath: "/repo" } } as const;

function fixture() {
  const call = vi.fn(async () => ({ status: "listed", pages: [] }) as unknown);
  const listen = vi.fn(() => (listener: (value: unknown) => void) => {
    listener({ status: "closed", extra: true });
    listener({ status: "closed" });
    return { dispose() {} };
  });
  const getChannel = vi.fn(() => ({ call, listen }));
  return { call, listen, getChannel, channelClient: { getChannel } as unknown as IChannelClient };
}

it("does not probe native plugin pages on connections without a delivery endpoint", () => {
  const { getChannel, channelClient } = fixture();
  const access = new RemoteServiceAccess(channelClient);
  expect(access.nativePluginPageService).toBeUndefined();
  expect(access.nativePluginGuiService).toBeUndefined();
  expect(getChannel).not.toHaveBeenCalledWith(ServiceChannels.NativePluginPages);
  expect(getChannel).not.toHaveBeenCalledWith(ServiceChannels.NativePluginGui);
});

it("sends only renderer settings operations and filters invalid events", async () => {
  const { call, listen, channelClient } = fixture();
  const service = new RemoteServiceAccess(channelClient, { nativePluginPages: true })
    .nativePluginPageService!;
  const command = { action: "subscribe", instanceId: "pg-1" } as const;
  const invalid = { ...command, workspace: list.workspace };
  await expect(service.requestSettings!(invalid)).rejects.toThrow("Plugin page is not available");
  expect(call).not.toHaveBeenCalled();
  await service.requestSettings!(command);
  expect(call).toHaveBeenCalledExactlyOnceWith("settings", command);
  const listener = vi.fn();
  service.onHostSettings!(command.instanceId)(listener).dispose();
  expect(listen).toHaveBeenCalledExactlyOnceWith("hostSettings", command.instanceId);
  expect(listener).toHaveBeenCalledExactlyOnceWith({ status: "closed" });
});

it("bridges nativePlugin/gui request and events over ServiceChannels.NativePluginGui", async () => {
  const { call, listen, getChannel, channelClient } = fixture();
  const access = new RemoteServiceAccess(channelClient, { nativePluginPages: true });
  const gui = access.nativePluginGuiService!;
  expect(getChannel).toHaveBeenCalledWith(ServiceChannels.NativePluginGui);

  call.mockResolvedValueOnce({ status: "contributions", contributions: [] });
  await expect(
    gui.request({ kind: "listContributions", workspace: { workspacePath: "/repo" } }),
  ).resolves.toEqual({ status: "contributions", contributions: [] });
  expect(call).toHaveBeenCalledWith("request", {
    kind: "listContributions",
    workspace: { workspacePath: "/repo" },
  });

  // 禁止注入保留字段
  await expect(
    gui.request({
      kind: "call",
      workspace: { workspacePath: "/repo" },
      pluginId: "p@local",
      method: "run",
      commandId: "cmd-1",
      params: { attachmentId: "spoofed" },
    }),
  ).rejects.toThrow("Plugin GUI bridge is unavailable");

  gui.onGuiEvent?.("/repo")(() => {});
  expect(listen).toHaveBeenCalledWith("events", "/repo");
});

it("offers only typed page controls and validates replies against the operation", async () => {
  const { call, getChannel, channelClient } = fixture();
  const service = new RemoteServiceAccess(channelClient, { nativePluginPages: true })
    .nativePluginPageService!;
  expect(getChannel).toHaveBeenCalledWith(ServiceChannels.NativePluginPages);
  const forged = { ...list, connectionAttachmentId: "forged" };
  await expect(service.control(forged)).rejects.toThrow("Plugin page is not available");
  expect(call).not.toHaveBeenCalled();
  await expect(service.control(list)).resolves.toEqual({ status: "listed", pages: [] });
  expect(call).toHaveBeenCalledExactlyOnceWith("control", list);
  call.mockResolvedValueOnce({ status: "closed" });
  await expect(service.control(list)).rejects.toThrow("Plugin page is not available");
});
