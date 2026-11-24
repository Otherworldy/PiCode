import { describe, expect, it } from "vitest";
import type { PluginScopedPlatformFileReference } from "@picode/shared";
import {
  createPluginScopedPlatformPort,
  resolveNavigatorClipboard,
  type PluginScopedPlatformClipboardPort,
  type PluginScopedPlatformClientFile,
  type PluginScopedPlatformFileHandover,
  type PluginScopedPlatformFileHandoverOutcome,
  type PluginScopedPlatformFileSelection,
  type PluginScopedPlatformFileSelectionPorts,
  type PluginScopedPlatformIntentKind,
  type PluginScopedPlatformPlatformPort,
} from "./pluginScopedPlatformPort.js";

const workspaceRoot = "/work/root";
const insidePath = `${workspaceRoot}/docs/readme.md`;
const outsidePath = "/other/secret.md";

const workspaceReference: PluginScopedPlatformFileReference = {
  displayName: "readme.md",
  referenceId: "workspace-ref-0001",
  source: "workspace",
};
const clientReference: PluginScopedPlatformFileReference = {
  displayName: "photo.jpg",
  referenceId: "client-ref-000001",
  source: "client-device",
};

function createPlatform(handlers: Partial<PluginScopedPlatformPlatformPort> = {}) {
  const calls: string[] = [];
  const platform: PluginScopedPlatformPlatformPort = {
    openExternal: (url) => {
      calls.push(`openExternal:${url}`);
    },
    openExternalFile: async (path) => {
      calls.push(`openExternalFile:${path}`);
      return { success: true };
    },
    ...handlers,
  };
  return { calls, platform };
}

function createClipboard(options: { fail?: boolean } = {}) {
  const written: string[] = [];
  const clipboard: PluginScopedPlatformClipboardPort = {
    writeText: async (text) => {
      written.push(text);
      if (options.fail) throw new Error("clipboard denied");
    },
  };
  return { clipboard, written };
}

/** bridge 注入的一次性手势接纳；`calls` 用来断言未执行路径没有消耗手势。 */
function createGesture(accepted: boolean | "throws" = true) {
  let calls = 0;
  return {
    consumeUserGesture: () => {
      calls += 1;
      if (accepted === "throws") throw new Error("no attachment");
      return accepted;
    },
    get calls() {
      return calls;
    },
  };
}

/**
 * 文件选择端口夹具：默认成功选中并交接，可逐项替换以断言取消、失败与拒绝。
 * `handed` 记录交接端口实际收到的选中项。
 */
function createFileSelection(
  options: {
    handover?: PluginScopedPlatformFileHandover;
    selectClientFile?: () => Promise<PluginScopedPlatformClientFile | null>;
    selectWorkspaceFile?: () => Promise<string | null>;
    workspaceRoot?: string | null;
  } = {},
) {
  const calls: string[] = [];
  const handed: PluginScopedPlatformFileSelection[] = [];
  const handover: PluginScopedPlatformFileHandover =
    options.handover ??
    (async (selection) => ({
      reference: selection.source === "workspace" ? workspaceReference : clientReference,
      status: "handed-over",
    }));
  const workspaceBoundary = options.workspaceRoot === null ? undefined : workspaceRoot;
  const fileSelection: PluginScopedPlatformFileSelectionPorts = {
    handover: async (selection) => {
      handed.push(selection);
      return handover(selection);
    },
    selectClientFile:
      options.selectClientFile ??
      (async () => {
        calls.push("selectClientFile");
        return null;
      }),
    selectWorkspaceFile:
      options.selectWorkspaceFile ??
      (async () => {
        calls.push("selectWorkspaceFile");
        return insidePath;
      }),
    workspaceRoot: workspaceBoundary,
  };
  return { calls, fileSelection, handed };
}

function handoverThrows(message: string): PluginScopedPlatformFileHandover {
  return async () => {
    throw new Error(message);
  };
}

function handoverOutcome(
  outcome: PluginScopedPlatformFileHandoverOutcome,
): PluginScopedPlatformFileHandover {
  return async () => outcome;
}

describe("plugin scoped platform port: copy text", () => {
  it("有真实手势才写剪贴板，并返回完成回执", async () => {
    const { calls, platform } = createPlatform();
    const { clipboard, written } = createClipboard();
    const gesture = createGesture(true);
    const port = createPluginScopedPlatformPort({ clientKind: "desktop", clipboard, platform });

    const result = await port.run({
      consumeUserGesture: gesture.consumeUserGesture,
      intent: "copy-text",
      target: { kind: "text", text: "hello" },
    });

    expect(result).toEqual({ intent: "copy-text", status: "completed" });
    expect(written).toEqual(["hello"]);
    expect(gesture.calls).toBe(1);
    expect(calls).toEqual([]);
  });

  it("没有手势就不写剪贴板，也不谎报成功", async () => {
    const { platform } = createPlatform();
    const { clipboard, written } = createClipboard();
    const gesture = createGesture(false);
    const port = createPluginScopedPlatformPort({ clientKind: "desktop", clipboard, platform });

    const result = await port.run({
      consumeUserGesture: gesture.consumeUserGesture,
      intent: "copy-text",
      target: { kind: "text", text: "hello" },
    });

    expect(result).toEqual({ intent: "copy-text", reason: "gesture-missing", status: "rejected" });
    expect(written).toEqual([]);
  });

  it("手势接纳抛错按未接纳处理", async () => {
    const { platform } = createPlatform();
    const { clipboard, written } = createClipboard();
    const gesture = createGesture("throws");
    const port = createPluginScopedPlatformPort({ clientKind: "desktop", clipboard, platform });

    const result = await port.run({
      consumeUserGesture: gesture.consumeUserGesture,
      intent: "copy-text",
      target: { kind: "text", text: "hello" },
    });

    expect(result).toMatchObject({ reason: "gesture-missing", status: "rejected" });
    expect(written).toEqual([]);
  });

  it("剪贴板写入失败如实报告失败，不返回完成", async () => {
    const { platform } = createPlatform();
    const { clipboard } = createClipboard({ fail: true });
    const gesture = createGesture(true);
    const port = createPluginScopedPlatformPort({ clientKind: "desktop", clipboard, platform });

    const result = await port.run({
      consumeUserGesture: gesture.consumeUserGesture,
      intent: "copy-text",
      target: { kind: "text", text: "hello" },
    });

    expect(result).toMatchObject({
      detail: "clipboard denied",
      intent: "copy-text",
      reason: "clipboard-write-failed",
      status: "failed",
    });
  });

  it("超长文本与空文本在消耗手势前被拒绝", async () => {
    const { platform } = createPlatform();
    const { clipboard, written } = createClipboard();
    const gesture = createGesture(true);
    const port = createPluginScopedPlatformPort({ clientKind: "desktop", clipboard, platform });

    const tooLarge = await port.run({
      consumeUserGesture: gesture.consumeUserGesture,
      intent: "copy-text",
      target: { kind: "text", text: "x".repeat(1_000_000) },
    });
    const empty = await port.run({
      consumeUserGesture: gesture.consumeUserGesture,
      intent: "copy-text",
      target: { kind: "text", text: "" },
    });

    expect(tooLarge).toMatchObject({ reason: "target-text-too-large", status: "rejected" });
    expect(empty).toMatchObject({ reason: "target-empty-text", status: "rejected" });
    expect(written).toEqual([]);
    expect(gesture.calls).toBe(0);
  });

  it("当前客户端没有剪贴板时发布不可用，不执行", async () => {
    const { platform } = createPlatform();
    const gesture = createGesture(true);
    const port = createPluginScopedPlatformPort({ clientKind: "web", platform });

    expect(port.availability().find((row) => row.intent === "copy-text")).toEqual({
      available: false,
      device: "client-device",
      intent: "copy-text",
      reason: "clipboard-unavailable",
    });
    const result = await port.run({
      consumeUserGesture: gesture.consumeUserGesture,
      intent: "copy-text",
      target: { kind: "text", text: "hello" },
    });
    expect(result).toEqual({
      intent: "copy-text",
      reason: "clipboard-unavailable",
      status: "unavailable",
    });
    expect(gesture.calls).toBe(0);
  });
});

describe("plugin scoped platform port: open url", () => {
  it("打开外链只交付给平台，结果标记为 dispatched 而不是已完成", async () => {
    const { calls, platform } = createPlatform();
    const gesture = createGesture(true);
    const port = createPluginScopedPlatformPort({ clientKind: "desktop", platform });

    const result = await port.run({
      consumeUserGesture: gesture.consumeUserGesture,
      intent: "open-url",
      target: { kind: "url", url: "https://example.test/doc" },
    });

    expect(result).toEqual({ intent: "open-url", status: "dispatched" });
    expect(calls).toEqual(["openExternal:https://example.test/doc"]);
  });

  it("插件给的任意 URL 与非 http 协议被拒绝", async () => {
    const { calls, platform } = createPlatform();
    const gesture = createGesture(true);
    const port = createPluginScopedPlatformPort({ clientKind: "desktop", platform });

    const result = await port.run({
      consumeUserGesture: gesture.consumeUserGesture,
      intent: "open-url",
      target: { kind: "url", url: "javascript:alert(1)" },
    });

    expect(result).toMatchObject({ reason: "target-url-unsupported", status: "rejected" });
    expect(calls).toEqual([]);
    expect(gesture.calls).toBe(0);
  });

  it("平台打开外链抛错时如实失败", async () => {
    const platform: PluginScopedPlatformPlatformPort = {
      openExternal: () => {
        throw new Error("shell unavailable");
      },
    };
    const gesture = createGesture(true);
    const port = createPluginScopedPlatformPort({ clientKind: "desktop", platform });

    const result = await port.run({
      consumeUserGesture: gesture.consumeUserGesture,
      intent: "open-url",
      target: { kind: "url", url: "https://example.test/" },
    });

    expect(result).toMatchObject({ reason: "open-failed", status: "failed" });
  });
});

describe("plugin scoped platform port: open workspace file", () => {
  it("桌面端打开工作区根内的文件，按平台回执确认", async () => {
    const { calls, platform } = createPlatform();
    const gesture = createGesture(true);
    const port = createPluginScopedPlatformPort({ clientKind: "desktop", platform });

    const result = await port.run({
      consumeUserGesture: gesture.consumeUserGesture,
      intent: "open-workspace-file",
      target: { kind: "workspace-file", path: insidePath, workspaceRoot },
    });

    expect(result).toEqual({ intent: "open-workspace-file", status: "completed" });
    expect(calls).toEqual([`openExternalFile:${insidePath}`]);
  });

  it("平台回执 success:false 时报失败并带上宿主原因", async () => {
    const { platform } = createPlatform({
      openExternalFile: async () => ({ error: "no default app", success: false }),
    });
    const gesture = createGesture(true);
    const port = createPluginScopedPlatformPort({ clientKind: "desktop", platform });

    const result = await port.run({
      consumeUserGesture: gesture.consumeUserGesture,
      intent: "open-workspace-file",
      target: { kind: "workspace-file", path: insidePath, workspaceRoot },
    });

    expect(result).toMatchObject({
      detail: "no default app",
      reason: "open-failed",
      status: "failed",
    });
  });

  it("逃出工作区根的路径被拒绝，平台不会被调用", async () => {
    const { calls, platform } = createPlatform();
    const gesture = createGesture(true);
    const port = createPluginScopedPlatformPort({ clientKind: "desktop", platform });

    const result = await port.run({
      consumeUserGesture: gesture.consumeUserGesture,
      intent: "open-workspace-file",
      target: { kind: "workspace-file", path: "/work/root/../secret", workspaceRoot },
    });

    expect(result).toMatchObject({ reason: "target-file-outside-workspace", status: "rejected" });
    expect(calls).toEqual([]);
    expect(gesture.calls).toBe(0);
  });

  it("手机端发布不可用并且不执行桌面路径", async () => {
    const { calls, platform } = createPlatform();
    const gesture = createGesture(true);
    const port = createPluginScopedPlatformPort({ clientKind: "mobile", platform });

    const result = await port.run({
      consumeUserGesture: gesture.consumeUserGesture,
      intent: "open-workspace-file",
      target: { kind: "workspace-file", path: insidePath, workspaceRoot },
    });

    expect(result).toEqual({
      intent: "open-workspace-file",
      reason: "workspace-host-requires-desktop-client",
      status: "unavailable",
    });
    expect(calls).toEqual([]);
    expect(gesture.calls).toBe(0);
  });
});

describe("plugin scoped platform port: desktop file selection", () => {
  it("选到工作区内文件后交给 Host 交接，结果只带受管引用", async () => {
    const { platform } = createPlatform();
    const { fileSelection, handed } = createFileSelection();
    const gesture = createGesture(true);
    const port = createPluginScopedPlatformPort({ clientKind: "desktop", fileSelection, platform });

    const result = await port.run({
      consumeUserGesture: gesture.consumeUserGesture,
      intent: "select-file",
      target: { kind: "selection", source: "workspace" },
    });

    expect(result).toEqual({
      intent: "select-file",
      reference: workspaceReference,
      status: "selected",
    });
    expect(handed).toEqual([{ path: insidePath, source: "workspace" }]);
    expect(gesture.calls).toBe(1);
    // 绝对路径只在适配层与交接端口之间传递，不能出现在插件能看到的结果里。
    expect(JSON.stringify(result)).not.toContain(workspaceRoot);
  });

  it("关掉选择框按 selection 阶段取消，交接不被调用", async () => {
    const { platform } = createPlatform();
    const { fileSelection, handed } = createFileSelection({
      selectWorkspaceFile: async () => null,
    });
    const gesture = createGesture(true);
    const port = createPluginScopedPlatformPort({ clientKind: "desktop", fileSelection, platform });

    const result = await port.run({
      consumeUserGesture: gesture.consumeUserGesture,
      intent: "select-file",
      target: { kind: "selection", source: "workspace" },
    });

    expect(result).toEqual({ intent: "select-file", stage: "selection", status: "cancelled" });
    expect(handed).toEqual([]);
    expect(gesture.calls).toBe(1);
  });

  it("选到工作区外按拒绝结算，不交接也不谎报选中", async () => {
    const { platform } = createPlatform();
    const { fileSelection, handed } = createFileSelection({
      selectWorkspaceFile: async () => outsidePath,
    });
    const gesture = createGesture(true);
    const port = createPluginScopedPlatformPort({ clientKind: "desktop", fileSelection, platform });

    const result = await port.run({
      consumeUserGesture: gesture.consumeUserGesture,
      intent: "select-file",
      target: { kind: "selection", source: "workspace" },
    });

    expect(result).toMatchObject({
      reason: "target-file-outside-workspace",
      status: "rejected",
    });
    expect(handed).toEqual([]);
  });

  it("选择框抛错按 file-selection-failed 结算，不写成取消", async () => {
    const { platform } = createPlatform();
    const { fileSelection } = createFileSelection({
      selectWorkspaceFile: async () => {
        throw new Error("dialog unavailable");
      },
    });
    const gesture = createGesture(true);
    const port = createPluginScopedPlatformPort({ clientKind: "desktop", fileSelection, platform });

    const result = await port.run({
      consumeUserGesture: gesture.consumeUserGesture,
      intent: "select-file",
      target: { kind: "selection", source: "workspace" },
    });

    expect(result).toMatchObject({
      detail: "dialog unavailable",
      reason: "file-selection-failed",
      status: "failed",
    });
  });

  it("交接返回取消时按 handover 阶段取消", async () => {
    const { platform } = createPlatform();
    const { fileSelection } = createFileSelection({
      handover: handoverOutcome({ status: "cancelled" }),
    });
    const gesture = createGesture(true);
    const port = createPluginScopedPlatformPort({ clientKind: "desktop", fileSelection, platform });

    const result = await port.run({
      consumeUserGesture: gesture.consumeUserGesture,
      intent: "select-file",
      target: { kind: "selection", source: "workspace" },
    });

    expect(result).toEqual({ intent: "select-file", stage: "handover", status: "cancelled" });
  });

  it("把手机本机来源当成桌面工作区选择时拒绝，不打开选择框", async () => {
    const { platform } = createPlatform();
    const { calls, fileSelection, handed } = createFileSelection();
    const gesture = createGesture(true);
    const port = createPluginScopedPlatformPort({ clientKind: "desktop", fileSelection, platform });

    const result = await port.run({
      consumeUserGesture: gesture.consumeUserGesture,
      intent: "select-file",
      target: { kind: "selection", source: "client-device" },
    });

    expect(result).toMatchObject({
      reason: "target-selection-source-mismatch",
      status: "rejected",
    });
    expect(calls).toEqual([]);
    expect(handed).toEqual([]);
    expect(gesture.calls).toBe(0);
  });

  it("交接抛错与不合格引用都按 file-handover-failed 结算", async () => {
    const { platform } = createPlatform();
    const gesture = createGesture(true);

    const throwing = await createPluginScopedPlatformPort({
      clientKind: "desktop",
      fileSelection: createFileSelection({ handover: handoverThrows("host offline") })
        .fileSelection,
      platform,
    }).run({
      consumeUserGesture: gesture.consumeUserGesture,
      intent: "select-file",
      target: { kind: "selection", source: "workspace" },
    });
    expect(throwing).toMatchObject({
      detail: "host offline",
      reason: "file-handover-failed",
      status: "failed",
    });

    const invalidReferences: PluginScopedPlatformFileReference[] = [
      { displayName: "readme.md", referenceId: "too-short", source: "workspace" },
      { displayName: "docs/readme.md", referenceId: "workspace-ref-0002", source: "workspace" },
      clientReference,
    ];
    for (const reference of invalidReferences) {
      const result = await createPluginScopedPlatformPort({
        clientKind: "desktop",
        fileSelection: createFileSelection({
          handover: handoverOutcome({ reference, status: "handed-over" }),
        }).fileSelection,
        platform,
      }).run({
        consumeUserGesture: gesture.consumeUserGesture,
        intent: "select-file",
        target: { kind: "selection", source: "workspace" },
      });
      expect(result).toMatchObject({ reason: "file-handover-failed", status: "failed" });
    }
  });
});

describe("plugin scoped platform port: client-device file selection", () => {
  const clientFile: PluginScopedPlatformClientFile = {
    displayName: "photo.jpg",
    handle: { name: "photo.jpg" },
  };

  function createMobilePort(options: Parameters<typeof createFileSelection>[0] = {}) {
    const { platform } = createPlatform();
    const fileSelection = createFileSelection({
      selectClientFile: async () => clientFile,
      ...options,
    });
    const gesture = createGesture(true);
    return {
      ...fileSelection,
      gesture,
      port: createPluginScopedPlatformPort({
        clientKind: "mobile",
        fileSelection: fileSelection.fileSelection,
        platform,
      }),
    };
  }

  it("手机选中本机文件后交接，引用来源是客户端设备", async () => {
    const { gesture, handed, port } = createMobilePort();

    const result = await port.run({
      consumeUserGesture: gesture.consumeUserGesture,
      intent: "select-file",
      target: { kind: "selection", source: "client-device" },
    });

    expect(result).toEqual({
      intent: "select-file",
      reference: clientReference,
      status: "selected",
    });
    expect(handed).toEqual([
      { displayName: "photo.jpg", handle: clientFile.handle, source: "client-device" },
    ]);
    expect(gesture.calls).toBe(1);
  });

  it("手机取消本机选择是 selection 阶段的取消", async () => {
    const { gesture, handed, port } = createMobilePort({ selectClientFile: async () => null });

    const result = await port.run({
      consumeUserGesture: gesture.consumeUserGesture,
      intent: "select-file",
      target: { kind: "selection", source: "client-device" },
    });

    expect(result).toEqual({ intent: "select-file", stage: "selection", status: "cancelled" });
    expect(handed).toEqual([]);
  });

  it("手机已选中但授权转交没完成是 handover 阶段的取消", async () => {
    const { gesture, handed, port } = createMobilePort({
      handover: handoverOutcome({ status: "cancelled" }),
    });

    const result = await port.run({
      consumeUserGesture: gesture.consumeUserGesture,
      intent: "select-file",
      target: { kind: "selection", source: "client-device" },
    });

    expect(result).toEqual({ intent: "select-file", stage: "handover", status: "cancelled" });
    expect(handed).toHaveLength(1);
  });

  it("把桌面工作区来源当成本机选择时拒绝，不打开选择框", async () => {
    const { calls, gesture, handed, port } = createMobilePort();

    const result = await port.run({
      consumeUserGesture: gesture.consumeUserGesture,
      intent: "select-file",
      target: { kind: "selection", source: "workspace" },
    });

    expect(result).toMatchObject({
      reason: "target-selection-source-mismatch",
      status: "rejected",
    });
    expect(calls).toEqual([]);
    expect(handed).toEqual([]);
    expect(gesture.calls).toBe(0);
  });
});

describe("plugin scoped platform port: guards", () => {
  it("意图与目标形状不一致时拒绝", async () => {
    const { calls, platform } = createPlatform();
    const gesture = createGesture(true);
    const port = createPluginScopedPlatformPort({ clientKind: "desktop", platform });

    const result = await port.run({
      consumeUserGesture: gesture.consumeUserGesture,
      intent: "open-url",
      target: { kind: "text", text: "hello" },
    });

    expect(result).toMatchObject({ reason: "target-kind-mismatch", status: "rejected" });
    expect(calls).toEqual([]);
  });

  it("伪造的意图 ID 被拒绝，不进入执行", async () => {
    const { calls, platform } = createPlatform();
    const gesture = createGesture(true);
    const port = createPluginScopedPlatformPort({ clientKind: "desktop", platform });

    const result = await port.run({
      consumeUserGesture: gesture.consumeUserGesture,
      intent: "remove-workspace" as PluginScopedPlatformIntentKind,
      target: { kind: "text", text: "hello" },
    });

    expect(result).toMatchObject({ reason: "intent-unsupported", status: "rejected" });
    expect(calls).toEqual([]);
    expect(gesture.calls).toBe(0);
  });

  it("文件选择没有执行端口时按共享码宣告不可用，运行时不执行", async () => {
    const { platform } = createPlatform();
    const gesture = createGesture(true);
    const port = createPluginScopedPlatformPort({ clientKind: "desktop", platform });

    expect(port.availability().find((row) => row.intent === "select-file")).toEqual({
      available: false,
      device: "workspace-host",
      intent: "select-file",
      reason: "file-selection-unavailable",
    });
    const result = await port.run({
      consumeUserGesture: gesture.consumeUserGesture,
      intent: "select-file",
      target: { kind: "text", text: "hello" },
    });
    expect(result).toEqual({
      intent: "select-file",
      reason: "file-selection-unavailable",
      status: "unavailable",
    });
    expect(gesture.calls).toBe(0);
  });

  it("手机的文件选择落在客户端设备，但在转交端口接线前不读任何本地文件", async () => {
    const { calls, platform } = createPlatform();
    const gesture = createGesture(true);
    const port = createPluginScopedPlatformPort({ clientKind: "mobile", platform });

    expect(port.availability().find((row) => row.intent === "select-file")).toEqual({
      available: false,
      device: "client-device",
      intent: "select-file",
      reason: "file-selection-unavailable",
    });
    const result = await port.run({
      consumeUserGesture: gesture.consumeUserGesture,
      intent: "select-file",
      target: { kind: "workspace-file", path: insidePath, workspaceRoot },
    });
    expect(result).toEqual({
      intent: "select-file",
      reason: "file-selection-unavailable",
      status: "unavailable",
    });
    expect(calls).toEqual([]);
    expect(gesture.calls).toBe(0);
  });

  it("没有真实手势就不打开选择框", async () => {
    const { platform } = createPlatform();
    const { calls, fileSelection, handed } = createFileSelection();
    const gesture = createGesture(false);
    const port = createPluginScopedPlatformPort({ clientKind: "desktop", fileSelection, platform });

    const result = await port.run({
      consumeUserGesture: gesture.consumeUserGesture,
      intent: "select-file",
      target: { kind: "selection", source: "workspace" },
    });

    expect(result).toEqual({
      intent: "select-file",
      reason: "gesture-missing",
      status: "rejected",
    });
    expect(calls).toEqual([]);
    expect(handed).toEqual([]);
  });

  it("缺少交接端口时按共享不可用码返回，不打开选择框", async () => {
    const { platform } = createPlatform();
    const { calls, fileSelection } = createFileSelection();
    const gesture = createGesture(true);
    const port = createPluginScopedPlatformPort({
      clientKind: "desktop",
      fileSelection: { ...fileSelection, handover: undefined },
      platform,
    });

    const result = await port.run({
      consumeUserGesture: gesture.consumeUserGesture,
      intent: "select-file",
      target: { kind: "selection", source: "workspace" },
    });

    expect(result).toEqual({
      intent: "select-file",
      reason: "file-selection-unavailable",
      status: "unavailable",
    });
    expect(calls).toEqual([]);
    expect(gesture.calls).toBe(0);
  });
});

describe("navigator clipboard probe", () => {
  it("只在真实存在 writeText 时返回端口，并保留 clipboard 接收者", async () => {
    const written: string[] = [];
    const clipboard = {
      writeText(text: string) {
        written.push(`${this === clipboard ? "bound" : "unbound"}:${text}`);
        return Promise.resolve();
      },
    };

    const port = resolveNavigatorClipboard({ clipboard });
    expect(port).toBeDefined();
    await port?.writeText("hi");
    expect(written).toEqual(["bound:hi"]);
    expect(resolveNavigatorClipboard({})).toBeUndefined();
    expect(resolveNavigatorClipboard(undefined)).toBeUndefined();
  });
});
