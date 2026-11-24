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
  expect(new RemoteServiceAccess(channelClient).nativePluginPageService).toBeUndefined();
  expect(getChannel).not.toHaveBeenCalledWith(ServiceChannels.NativePluginPages);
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

it("negotiates navigation through the page channel without accepting legacy replies for the new request", async () => {
  const { call, channelClient } = fixture();
  const service = new RemoteServiceAccess(channelClient, { nativePluginPages: true })
    .nativePluginPageService!;
  const target = { ...list, kind: "listWithNavigation" } as const;
  await expect(service.control(target)).rejects.toThrow("Plugin page is not available");
  expect(call).toHaveBeenLastCalledWith("control", target);
  const reply = { status: "listedWithNavigation", pages: [], navigationEntries: [] };
  call.mockResolvedValueOnce(reply);
  await expect(service.control(target)).resolves.toEqual(reply);
  call.mockResolvedValueOnce(reply);
  await expect(service.control(list)).rejects.toThrow("Plugin page is not available");
  await expect(service.control(list)).resolves.toEqual({ status: "listed", pages: [] });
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
