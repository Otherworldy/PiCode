import { describe, expect, it } from "vitest";
import {
  pluginScopedPlatformIntentDevice,
  resolvePluginScopedPlatformOpenUrl,
} from "@picode/shared";
import {
  isWorkspaceFilePathInside,
  pluginScopedPlatformResultIsConfirmed,
  pluginScopedPlatformTargetKindForIntent,
  resolvePluginScopedPlatformAvailability,
  splitHostAbsolutePath,
  type PluginScopedPlatformClipboardPort,
  type PluginScopedPlatformFileHandover,
  type PluginScopedPlatformPlatformPort,
} from "./scopedPlatformIntent.js";

const clipboard: PluginScopedPlatformClipboardPort = { writeText: async () => {} };
const desktopPlatform: PluginScopedPlatformPlatformPort = {
  openExternal: () => {},
  openExternalFile: async () => ({ success: true }),
};
const webPlatform: PluginScopedPlatformPlatformPort = { openExternal: () => {} };

describe("plugin scoped platform availability", () => {
  it("桌面端按共享能力表发布复制、打开 URL 与工作区文件打开，文件选择仍需宿主受管引用", () => {
    const rows = resolvePluginScopedPlatformAvailability({
      clientKind: "desktop",
      clipboard,
      platform: desktopPlatform,
    });
    expect(rows.map((row) => [row.intent, row.device, row.available])).toEqual([
      ["copy-text", "client-device", true],
      ["open-url", "client-device", true],
      ["open-workspace-file", "workspace-host", true],
      ["select-file", "workspace-host", false],
    ]);
    const selectFile = rows.find((row) => row.intent === "select-file");
    expect(selectFile).toEqual({
      available: false,
      device: "workspace-host",
      intent: "select-file",
      reason: "file-selection-unavailable",
    });
  });

  it("手机不宣告桌面工作区文件打开，避免把手机路径当成桌面工作区路径", () => {
    const rows = resolvePluginScopedPlatformAvailability({
      clientKind: "mobile",
      clipboard,
      platform: desktopPlatform,
    });
    expect(rows.find((row) => row.intent === "open-workspace-file")).toEqual({
      available: false,
      device: "workspace-host",
      intent: "open-workspace-file",
      reason: "workspace-host-requires-desktop-client",
    });
    expect(rows.find((row) => row.intent === "copy-text")?.available).toBe(true);
    expect(rows.find((row) => row.intent === "open-url")?.available).toBe(true);
  });

  it("手机的文件选择属于客户端设备，但转交端口未接线前仍宣告不可用", () => {
    const rows = resolvePluginScopedPlatformAvailability({
      clientKind: "mobile",
      clipboard,
      platform: desktopPlatform,
    });
    expect(rows.find((row) => row.intent === "select-file")).toEqual({
      available: false,
      device: "client-device",
      intent: "select-file",
      reason: "file-selection-unavailable",
    });
  });

  it("缺少剪贴板实现或文件打开实现时按能力缺失报原因", () => {
    const rows = resolvePluginScopedPlatformAvailability({
      clientKind: "desktop",
      platform: { openExternal: () => {} },
    });
    expect(rows.find((row) => row.intent === "copy-text")).toEqual({
      available: false,
      device: "client-device",
      intent: "copy-text",
      reason: "clipboard-unavailable",
    });
    expect(rows.find((row) => row.intent === "open-workspace-file")).toEqual({
      available: false,
      device: "workspace-host",
      intent: "open-workspace-file",
      reason: "open-workspace-file-unavailable",
    });
  });

  it("Web 端仍可打开外链，但工作区文件打开与文件选择都不可达", () => {
    const rows = resolvePluginScopedPlatformAvailability({
      clientKind: "web",
      clipboard,
      platform: webPlatform,
    });
    expect(rows.find((row) => row.intent === "open-url")?.available).toBe(true);
    expect(rows.find((row) => row.intent === "open-workspace-file")).toMatchObject({
      available: false,
      reason: "workspace-host-requires-desktop-client",
    });
    expect(rows.find((row) => row.intent === "select-file")).toEqual({
      available: false,
      device: "client-device",
      intent: "select-file",
      reason: "client-file-selection-unsupported",
    });
  });

  it("设备归属取共享表：桌面选择留在工作区，手机选择落在客户端设备", () => {
    expect(pluginScopedPlatformIntentDevice("copy-text", "desktop")).toBe("client-device");
    expect(pluginScopedPlatformIntentDevice("open-workspace-file", "mobile")).toBe(
      "workspace-host",
    );
    expect(pluginScopedPlatformIntentDevice("select-file", "desktop")).toBe("workspace-host");
    expect(pluginScopedPlatformIntentDevice("select-file", "mobile")).toBe("client-device");
  });

  it("意图到目标种类按客户端执行面固定", () => {
    expect(pluginScopedPlatformTargetKindForIntent("copy-text")).toBe("text");
    expect(pluginScopedPlatformTargetKindForIntent("open-url")).toBe("url");
    expect(pluginScopedPlatformTargetKindForIntent("open-workspace-file")).toBe("workspace-file");
    // 文件选择不消费引用，但仍要求 Host 解析出的选择来源，不能凭空选择。
    expect(pluginScopedPlatformTargetKindForIntent("select-file")).toBe("selection");
  });
});

describe("plugin scoped platform file selection availability", () => {
  const handover: PluginScopedPlatformFileHandover = async () => ({ status: "cancelled" });
  const desktopSelection = {
    handover,
    selectWorkspaceFile: async () => null,
    workspaceRoot: "/work/root",
  };

  it("桌面：选择框、工作区边界与交接端口齐备才宣告可用", () => {
    const rows = resolvePluginScopedPlatformAvailability({
      clientKind: "desktop",
      clipboard,
      fileSelection: desktopSelection,
      platform: desktopPlatform,
    });
    expect(rows.find((row) => row.intent === "select-file")).toEqual({
      available: true,
      device: "workspace-host",
      intent: "select-file",
    });
  });

  it("桌面：缺工作区边界、选择框或交接端口时按共享原因宣告不可用", () => {
    for (const fileSelection of [
      { handover, selectWorkspaceFile: async () => null },
      { handover, workspaceRoot: "/work/root" },
      { selectWorkspaceFile: async () => null, workspaceRoot: "/work/root" },
    ]) {
      const rows = resolvePluginScopedPlatformAvailability({
        clientKind: "desktop",
        clipboard,
        fileSelection,
        platform: desktopPlatform,
      });
      expect(rows.find((row) => row.intent === "select-file")).toEqual({
        available: false,
        device: "workspace-host",
        intent: "select-file",
        reason: "file-selection-unavailable",
      });
    }
  });

  it("手机：本机选择端口与交接齐备才宣告可用，设备仍是客户端", () => {
    const withHandover = resolvePluginScopedPlatformAvailability({
      clientKind: "mobile",
      clipboard,
      fileSelection: { handover, selectClientFile: async () => null },
      platform: desktopPlatform,
    });
    expect(withHandover.find((row) => row.intent === "select-file")).toEqual({
      available: true,
      device: "client-device",
      intent: "select-file",
    });

    const withoutHandover = resolvePluginScopedPlatformAvailability({
      clientKind: "mobile",
      clipboard,
      fileSelection: { selectClientFile: async () => null },
      platform: desktopPlatform,
    });
    expect(withoutHandover.find((row) => row.intent === "select-file")).toEqual({
      available: false,
      device: "client-device",
      intent: "select-file",
      reason: "file-selection-unavailable",
    });
  });

  it("Web 即使注入了本机选择端口也不宣告文件选择", () => {
    const rows = resolvePluginScopedPlatformAvailability({
      clientKind: "web",
      clipboard,
      fileSelection: { handover, selectClientFile: async () => null },
      platform: webPlatform,
    });
    expect(rows.find((row) => row.intent === "select-file")).toEqual({
      available: false,
      device: "client-device",
      intent: "select-file",
      reason: "client-file-selection-unsupported",
    });
  });
});

describe("shared url approval used by the client port", () => {
  it("只放行 http/https，不因来自 Host 就跳过校验", () => {
    expect(resolvePluginScopedPlatformOpenUrl("https://example.test/doc?a=1")).toBe(
      "https://example.test/doc?a=1",
    );
    for (const value of ["javascript:alert(1)", "file:///etc/passwd", "/tmp/x", ""]) {
      expect(resolvePluginScopedPlatformOpenUrl(value)).toBeNull();
    }
  });
});

describe("plugin workspace file boundary", () => {
  it("接受工作区根内的绝对路径", () => {
    expect(isWorkspaceFilePathInside("/work/root", "/work/root/src/a.ts")).toBe(true);
    expect(isWorkspaceFilePathInside("/work/root/", "/work/root/a.ts")).toBe(true);
    expect(isWorkspaceFilePathInside("/work/root", "/work/root/a/../b.ts")).toBe(true);
  });

  it("拒绝逃逸、同前缀兄弟目录、工作区根自身与相对路径", () => {
    expect(isWorkspaceFilePathInside("/work/root", "/work/root/../secret")).toBe(false);
    expect(isWorkspaceFilePathInside("/work/root", "/work/root/a/../../secret")).toBe(false);
    expect(isWorkspaceFilePathInside("/work/root", "/work/root2/a.ts")).toBe(false);
    expect(isWorkspaceFilePathInside("/work/root", "/work/root")).toBe(false);
    expect(isWorkspaceFilePathInside("/work/root", "src/a.ts")).toBe(false);
    expect(isWorkspaceFilePathInside("/work/root", "/other/a.ts")).toBe(false);
  });

  it("Windows 盘符路径按大小写不敏感比较，并拒绝跨盘", () => {
    expect(isWorkspaceFilePathInside("C:\\Work\\Root", "c:/work/root/src/a.ts")).toBe(true);
    expect(isWorkspaceFilePathInside("C:\\Work\\Root", "D:/work/root/a.ts")).toBe(false);
    expect(isWorkspaceFilePathInside("C:\\Work\\Root", "C:\\Work\\Root\\..\\Windows\\a")).toBe(
      false,
    );
  });

  it("UNC 共享按共享前缀比较，不允许跨共享", () => {
    expect(isWorkspaceFilePathInside("\\\\srv\\share\\root", "\\\\srv\\share\\root\\a.ts")).toBe(
      true,
    );
    expect(isWorkspaceFilePathInside("\\\\srv\\share\\root", "\\\\srv\\other\\root\\a.ts")).toBe(
      false,
    );
  });

  it("切分结果区分根类型，相对路径与非规范输入不可用", () => {
    expect(splitHostAbsolutePath("/a/b")?.root).toBe("posix");
    expect(splitHostAbsolutePath("C:/a")?.root).toBe("drive");
    expect(splitHostAbsolutePath("//srv/share/a")?.root).toBe("unc");
    expect(splitHostAbsolutePath("C:relative")).toBeNull();
    expect(splitHostAbsolutePath("")).toBeNull();
    expect(splitHostAbsolutePath("/a/\u0000b")).toBeNull();
  });
});

describe("plugin scoped platform result confirmation", () => {
  it("只有 completed 是真实回执，dispatched 只证明已交付", () => {
    expect(
      pluginScopedPlatformResultIsConfirmed({ intent: "copy-text", status: "completed" }),
    ).toBe(true);
    expect(
      pluginScopedPlatformResultIsConfirmed({ intent: "open-url", status: "dispatched" }),
    ).toBe(false);
    expect(
      pluginScopedPlatformResultIsConfirmed({
        intent: "open-url",
        reason: "open-failed",
        status: "failed",
      }),
    ).toBe(false);
    expect(
      pluginScopedPlatformResultIsConfirmed({
        intent: "open-url",
        reason: "gesture-missing",
        status: "rejected",
      }),
    ).toBe(false);
  });

  it("选择结果不是执行完成：选中与取消都不算已完成", () => {
    expect(
      pluginScopedPlatformResultIsConfirmed({
        intent: "select-file",
        stage: "selection",
        status: "cancelled",
      }),
    ).toBe(false);
    expect(
      pluginScopedPlatformResultIsConfirmed({
        intent: "select-file",
        reference: { displayName: "a.md", referenceId: "a1b2c3d4e5f6g7h8", source: "workspace" },
        status: "selected",
      }),
    ).toBe(false);
  });
});
