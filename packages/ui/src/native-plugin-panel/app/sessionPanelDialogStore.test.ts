import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  closeNativePluginSessionPanelDialog,
  getCurrentNativePluginSessionPanelDialog,
  openNativePluginSessionPanelDialog,
  subscribeNativePluginSessionPanelDialog,
} from "./sessionPanelDialogStore.js";

const target = { sessionId: "task-1", title: "Nightly build", workspacePath: "D:/work/a" };

beforeEach(() => {
  const current = getCurrentNativePluginSessionPanelDialog();
  if (current) closeNativePluginSessionPanelDialog(current.requestId);
});

describe("任务行会话插件面板对话框目标", () => {
  it("打开时复制目标，之后修改调用方对象不影响已打开的对话框", () => {
    const source = { ...target };
    const requestId = openNativePluginSessionPanelDialog(source);
    source.sessionId = "task-2";
    expect(getCurrentNativePluginSessionPanelDialog()).toEqual({ requestId, target });
  });

  it("再次打开替换目标并通知订阅者", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeNativePluginSessionPanelDialog(listener);
    const first = openNativePluginSessionPanelDialog(target);
    const second = openNativePluginSessionPanelDialog({ ...target, sessionId: "task-2" });
    expect(second).not.toBe(first);
    expect(listener).toHaveBeenCalledTimes(2);
    expect(getCurrentNativePluginSessionPanelDialog()?.target.sessionId).toBe("task-2");
    unsubscribe();
  });

  it("迟到的关闭请求不会关掉后来打开的另一个会话", () => {
    const stale = openNativePluginSessionPanelDialog(target);
    openNativePluginSessionPanelDialog({ ...target, sessionId: "task-2" });
    closeNativePluginSessionPanelDialog(stale);
    expect(getCurrentNativePluginSessionPanelDialog()?.target.sessionId).toBe("task-2");
  });

  it("关闭当前请求后目标清空", () => {
    const requestId = openNativePluginSessionPanelDialog(target);
    closeNativePluginSessionPanelDialog(requestId);
    expect(getCurrentNativePluginSessionPanelDialog()).toBeNull();
  });
});
