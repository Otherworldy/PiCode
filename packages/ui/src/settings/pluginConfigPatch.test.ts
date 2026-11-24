import { describe, expect, it } from "vitest";
import { buildPluginConfigPatch, canEditPluginUserConfig } from "./pluginConfigPatch.js";

describe("plugin configuration patch", () => {
  const plugin = { userConfig: { count: { type: "number" as const }, token: { sensitive: true } } };

  it("does not convert an empty numeric draft into zero", () => {
    expect(buildPluginConfigPatch(plugin, { count: "" }).options).toEqual({});
    expect(buildPluginConfigPatch(plugin, { count: "0" }).options).toEqual({ count: 0 });
  });

  it("requires credential storage only when writing a sensitive value", () => {
    expect(buildPluginConfigPatch(plugin, { token: "synthetic" }).credentialOptionKeys).toEqual([
      "token",
    ]);
    expect(buildPluginConfigPatch(plugin, { token: null })).toEqual({
      clearOptionKeys: ["token"],
      options: {},
      credentialOptionKeys: [],
    });
  });
});

describe("plugin user configuration entry", () => {
  it("accepts local desktop and paired Web attachments only for local workspaces", () => {
    const paired = { localDesktopHost: false, hasNativePluginPageService: true, isRemoteTarget: false };
    expect(canEditPluginUserConfig(paired)).toBe(true);
    expect(canEditPluginUserConfig({ ...paired, hasNativePluginPageService: false })).toBe(false);
    expect(canEditPluginUserConfig({ ...paired, isRemoteTarget: true })).toBe(false);
    expect(canEditPluginUserConfig({ ...paired, hasNativePluginPageService: false, localDesktopHost: true })).toBe(true);
  });
});
