import { zcodeProtocolMethods } from "@picode/shared";
import { describe, expect, it } from "vitest";
import { isNativePluginWrite, shouldBypassProcessingQueue } from "./transport-routing.js";

function request(method: string, params: unknown = { workspace: {} }): never {
  return { id: 1, method, params } as never;
}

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
