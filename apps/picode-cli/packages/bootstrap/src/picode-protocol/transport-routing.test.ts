import { zcodeProtocolMethods } from "@picode/shared";
import { V4_METHODS } from "@picode/shared/picode-protocol-v4";
import { describe, expect, it } from "vitest";
import { isNativePluginWrite, shouldBypassProcessingQueue } from "./transport-routing.js";

function request(method: string, params: unknown = { workspace: {} }): never {
  return { id: 1, method, params } as never;
}

it("slow SSH preparation cannot hold its cancel or the next conversation command in the FIFO", () => {
  for (const action of ["path","reserve","release"]) {
    expect(shouldBypassProcessingQueue(request(zcodeProtocolMethods.sshChatAttachment,{action}))).toBe(true);
  }
  expect(shouldBypassProcessingQueue(request(V4_METHODS.attachmentCommit,{uploadId:"ssh-chat-"+"a".repeat(32)}))).toBe(true);
  for(const uploadId of ["upload-normal","ssh-chat-invalid",null]){
    expect(shouldBypassProcessingQueue(request(V4_METHODS.attachmentCommit,{uploadId}))).toBe(false);
  }
});

describe("plugin marketplace source routing", () => {
  it("serializes the source toggle with market writes", () => {
    const toggle = request(zcodeProtocolMethods.pluginsMarketplaceSetSourceEnabled, {
      enabled: false,
      marketplace: "official",
      workspace: {},
    });
    expect(isNativePluginWrite(toggle)).toBe(true);
    // 写命令不能借设置页只读旁路绕过串行队列。
    expect(shouldBypassProcessingQueue(toggle)).toBe(false);
  });

  it("keeps the source read on the settings catalog bypass path", () => {
    const read = request(zcodeProtocolMethods.pluginsOverviewWithSources);
    expect(isNativePluginWrite(read)).toBe(false);
    expect(shouldBypassProcessingQueue(read)).toBe(true);
  });
});
