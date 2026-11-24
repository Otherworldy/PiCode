import type { ZCodeNativePluginPageSettingsTarget } from "@picode/shared";
import { describe, expect, it } from "vitest";
import { readNativePluginPageHostSettingsService } from "./hostSettings.js";

describe("native plugin page host settings service", () => {
  it("只有两个方法都存在的宿主服务才启用，并保留服务 this", async () => {
    expect(readNativePluginPageHostSettingsService(undefined)).toBeNull();
    expect(readNativePluginPageHostSettingsService({})).toBeNull();
    expect(
      readNativePluginPageHostSettingsService({
        requestSettings: () => Promise.resolve(),
      }),
    ).toBeNull();
    expect(
      readNativePluginPageHostSettingsService({
        onHostSettings: () => () => ({ dispose() {} }),
      }),
    ).toBeNull();

    const requests: ZCodeNativePluginPageSettingsTarget[] = [];
    const owner = {
      onHostSettings() {
        return () => ({ dispose() {} });
      },
      requestSettings(target: ZCodeNativePluginPageSettingsTarget) {
        requests.push(target);
        return Promise.resolve();
      },
    };
    const service = readNativePluginPageHostSettingsService(owner);
    expect(service).not.toBeNull();
    await service?.requestSettings({ action: "subscribe", instanceId: "pg-1" });
    expect(requests).toEqual([{ action: "subscribe", instanceId: "pg-1" }]);
  });
});
