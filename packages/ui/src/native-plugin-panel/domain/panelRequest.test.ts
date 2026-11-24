import { describe, expect, it } from "vitest";
import {
  buildNativePluginPanelScopeKey,
  buildNativePluginPanelTarget,
  createNativePluginPanelRequestTracker,
  readNativePluginPanelPortId,
} from "./panelRequest.js";

const baseScope = {
  portId: 1,
  remoteSessionId: null,
  runtimeRevision: 0,
  sessionId: "session-a",
  workspaceKey: "/workspace",
};

describe("原生插件面板请求身份", () => {
  it("会话、端口代次或远端 attachment 变化都会产生不同的请求身份", () => {
    const base = buildNativePluginPanelScopeKey(baseScope);
    expect(buildNativePluginPanelScopeKey({ ...baseScope })).toBe(base);
    expect(buildNativePluginPanelScopeKey({ ...baseScope, sessionId: "session-b" })).not.toBe(base);
    expect(buildNativePluginPanelScopeKey({ ...baseScope, runtimeRevision: 1 })).not.toBe(base);
    expect(buildNativePluginPanelScopeKey({ ...baseScope, remoteSessionId: "remote-1" })).not.toBe(
      base,
    );
    expect(buildNativePluginPanelScopeKey({ ...baseScope, workspaceKey: "/other" })).not.toBe(base);
    expect(buildNativePluginPanelScopeKey({ ...baseScope, portId: 2 })).not.toBe(base);
  });

  it("keeps workspace and session identifiers distinct when they contain separators", () => {
    const left = buildNativePluginPanelScopeKey({
      ...baseScope,
      workspaceKey: "a|b",
      remoteSessionId: "c",
    });
    const right = buildNativePluginPanelScopeKey({
      ...baseScope,
      workspaceKey: "a",
      remoteSessionId: "b|c",
    });
    expect(left).not.toBe(right);
  });

  it("同一端口实例的标识稳定，重连后的新实例标识不同", () => {
    const port = { id: "port" };
    expect(readNativePluginPanelPortId(port)).toBe(readNativePluginPanelPortId(port));
    expect(readNativePluginPanelPortId({ id: "port" })).not.toBe(readNativePluginPanelPortId(port));
  });

  it("目标切换后旧请求的迟到结果一律丢弃", () => {
    const tracker = createNativePluginPanelRequestTracker();
    const first = tracker.begin();
    expect(tracker.isCurrent(first)).toBe(true);

    // 会话切换 / 重新列举：新序号开始，旧请求即使随后返回也不再交付。
    const second = tracker.begin();
    expect(tracker.isCurrent(first)).toBe(false);
    expect(tracker.isCurrent(second)).toBe(true);

    // 卸载或端口关闭：所有在途结果失效。
    tracker.invalidate();
    expect(tracker.isCurrent(second)).toBe(false);
  });
});

describe("原生插件面板的扩展点选择器", () => {
  const target = {
    remoteSessionId: null,
    workspaceIdentity: "D:/work/a",
    workspacePath: "D:/work/a",
  };
  const base = {
    sessionId: "session-a",
    workspaceIdentity: "D:/work/a",
    workspacePath: "D:/work/a",
  };

  it("把调用方给出的扩展点写进列举与打开请求", () => {
    expect(
      buildNativePluginPanelTarget(target, "session-a", { kind: "list" }, "session.capsule.entry"),
    ).toEqual({ ...base, operation: { kind: "list", slot: "session.capsule.entry" } });
    expect(
      buildNativePluginPanelTarget(
        target,
        "session-a",
        { contributionId: "body", kind: "open", pluginId: "sample" },
        "session.capsule.body",
      ),
    ).toEqual({
      ...base,
      operation: {
        contributionId: "body",
        kind: "open",
        pluginId: "sample",
        slot: "session.capsule.body",
      },
    });
  });

  it("缺省不发选择器，Host 仍按 session.panel 裁决", () => {
    expect(buildNativePluginPanelTarget(target, "session-a", { kind: "list" })).toEqual({
      ...base,
      operation: { kind: "list" },
    });
    // 远端会话只作为目标透传，不改写选择器。
    expect(
      buildNativePluginPanelTarget(
        { ...target, remoteSessionId: "remote-1" },
        "session-a",
        { kind: "list" },
      ),
    ).toEqual({ ...base, operation: { kind: "list" }, remoteSessionId: "remote-1" });
  });

  it("实例续帧不接受扩展点，不能改投其它位置", () => {
    for (const operation of [
      { actionId: "run", commandId: "c-1", instanceId: "i-1", kind: "invoke" as const },
      { instanceId: "i-1", kind: "close" as const },
    ]) {
      expect(
        buildNativePluginPanelTarget(target, "session-a", operation, "session.capsule.body"),
      ).toEqual({ ...base, operation });
    }
  });
});
