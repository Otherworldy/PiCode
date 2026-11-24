import { describe, expect, it } from "vitest";
import {
  buildNativePluginPageLaunchScopeKey,
  buildNativePluginPageWorkspace,
  createNativePluginPageLaunchTracker,
  nativePluginPageScopeKey,
  readNativePluginPagePortId,
} from "./launchTarget.js";

describe("原生插件页面工作区 target", () => {
  it("本地工作区按事实拼装，只带有的字段", () => {
    expect(buildNativePluginPageWorkspace({ workspacePath: "/work/acme" })).toEqual({
      workspacePath: "/work/acme",
    });
    expect(
      buildNativePluginPageWorkspace({
        remoteSessionId: null,
        workspaceIdentity: "  /work/acme  ",
        workspacePath: "/work/acme",
      }),
    ).toEqual({ workspaceIdentity: "/work/acme", workspacePath: "/work/acme" });
  });

  it("远端会话与远端身份一律判为不支持，不拼 target", () => {
    expect(
      buildNativePluginPageWorkspace({ remoteSessionId: "remote-1", workspacePath: "/work/acme" }),
    ).toBeNull();
    expect(
      buildNativePluginPageWorkspace({
        workspaceIdentity: "remote:ssh:devbox:22:dev:/work/acme",
        workspacePath: "/work/acme",
      }),
    ).toBeNull();
    expect(buildNativePluginPageWorkspace({ workspacePath: "   " })).toBeNull();
    expect(
      buildNativePluginPageWorkspace({ workspaceIdentity: "  ", workspacePath: "/work/acme" }),
    ).toEqual({ workspacePath: "/work/acme" });
  });

  it("作用域键取 workspaceIdentity?.trim() || workspacePath", () => {
    expect(nativePluginPageScopeKey({ workspacePath: "/work/acme" })).toBe("/work/acme");
    expect(
      nativePluginPageScopeKey({ workspaceIdentity: " /work/acme ", workspacePath: "/mnt/acme" }),
    ).toBe("/work/acme");
  });
});

describe("请求身份", () => {
  it("端口标识按 services 实例稳定，换代后必然不同", () => {
    const first = {};
    const second = {};
    expect(readNativePluginPagePortId(first)).toBe(readNativePluginPagePortId(first));
    expect(readNativePluginPagePortId(first)).not.toBe(readNativePluginPagePortId(second));
  });

  it("作用域键覆盖工作区、路径与端口：任一项变化都换身份", () => {
    const base = {
      portId: 1,
      workspaceKey: "/work/acme",
      workspacePath: "/work/acme",
    };
    expect(buildNativePluginPageLaunchScopeKey(base)).toBe(
      buildNativePluginPageLaunchScopeKey({ ...base }),
    );
    for (const changed of [
      { ...base, portId: 2 },
      { ...base, workspaceKey: "/work/other" },
      { ...base, workspacePath: "/work/other" },
    ]) {
      expect(buildNativePluginPageLaunchScopeKey(changed)).not.toBe(
        buildNativePluginPageLaunchScopeKey(base),
      );
    }
  });

  it("只有最新序号的结果可以交付，失效后全部丢弃", () => {
    const tracker = createNativePluginPageLaunchTracker();
    const first = tracker.begin();
    const second = tracker.begin();
    expect(tracker.isCurrent(first)).toBe(false);
    expect(tracker.isCurrent(second)).toBe(true);
    tracker.invalidate();
    expect(tracker.isCurrent(second)).toBe(false);
  });
});