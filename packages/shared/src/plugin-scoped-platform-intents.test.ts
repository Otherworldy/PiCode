import { describe, expect, it } from "vitest";
import {
  PLUGIN_SCOPED_PLATFORM_CLIENT_KINDS,
  PLUGIN_SCOPED_PLATFORM_CLIPBOARD_MAX_CHARS,
  PLUGIN_SCOPED_PLATFORM_INTENT_CONTRACT_VERSION,
  PLUGIN_SCOPED_PLATFORM_INTENT_DEVICE_TABLE,
  PLUGIN_SCOPED_PLATFORM_INTENT_KINDS,
  PLUGIN_SCOPED_PLATFORM_REFERENCE_ID_MAX_CHARS,
  PLUGIN_SCOPED_PLATFORM_SELECTED_FILE_LIMIT,
  isPluginScopedPlatformReferenceId,
  normalizePluginScopedPlatformRelativePath,
  parsePluginScopedPlatformIntentRequest,
  parsePluginScopedPlatformIntentResult,
  parsePluginScopedPlatformResolvedTarget,
  pluginScopedPlatformFileReferenceSchema,
  pluginScopedPlatformIntentAvailabilitySchema,
  pluginScopedPlatformIntentDevice,
  pluginScopedPlatformIntentRequiresReference,
  pluginScopedPlatformSelectionMatchesSource,
  resolvePluginScopedPlatformIntentAvailability,
  resolvePluginScopedPlatformOpenUrl,
  type PluginScopedPlatformClientCapabilities,
} from "./plugin-scoped-platform-intents.js";

/**
 * 受控平台意图的共享契约：插件只能给意图 ID 和 Host 签发的不透明引用，目标由 Host 解析，
 * 设备归属按客户端发布，文件选择只有单文件 + 取消语义。这里一条断言放松，宿主侧就会多出
 * 一条「插件自带路径/URL/shell」的可执行口子。
 */

const APPROVED_REFERENCE_ID = "AbCdEf0123456789_workspace";
const SELECTION_REFERENCE_ID = "AbCdEf0123456789_selected";

const desktopCapabilities: PluginScopedPlatformClientCapabilities = {
  clientKind: "desktop",
  clipboardText: true,
  openApprovedUrl: true,
  openWorkspaceFile: true,
  selectWorkspaceFile: true,
  selectClientFile: false,
};

const mobileCapabilities: PluginScopedPlatformClientCapabilities = {
  clientKind: "mobile",
  clipboardText: true,
  openApprovedUrl: true,
  openWorkspaceFile: true,
  selectWorkspaceFile: false,
  selectClientFile: true,
};

function availabilityFor(capabilities: PluginScopedPlatformClientCapabilities, intent: string) {
  const rows = resolvePluginScopedPlatformIntentAvailability(capabilities);
  return rows.find((row) => row.intent === intent);
}

describe("platform intent catalog", () => {
  it("declares every intent for every client and publishes the contract version", () => {
    expect(PLUGIN_SCOPED_PLATFORM_INTENT_CONTRACT_VERSION).toBe(1);
    for (const clientKind of PLUGIN_SCOPED_PLATFORM_CLIENT_KINDS) {
      const row = PLUGIN_SCOPED_PLATFORM_INTENT_DEVICE_TABLE[clientKind];
      expect(Object.keys(row).sort()).toEqual([...PLUGIN_SCOPED_PLATFORM_INTENT_KINDS].sort());
    }
  });

  it("keeps file selection on the workspace host for desktop and on the client device for mobile", () => {
    expect(pluginScopedPlatformIntentDevice("select-file", "desktop")).toBe("workspace-host");
    expect(pluginScopedPlatformIntentDevice("select-file", "mobile")).toBe("client-device");
    // 工作区文件打开永远属于目标工作区宿主，与客户端无关。
    for (const clientKind of PLUGIN_SCOPED_PLATFORM_CLIENT_KINDS) {
      expect(pluginScopedPlatformIntentDevice("open-workspace-file", clientKind)).toBe(
        "workspace-host",
      );
      expect(pluginScopedPlatformIntentDevice("copy-text", clientKind)).toBe("client-device");
    }
  });

  it("only the resource-opening intents consume a host-issued reference", () => {
    expect(pluginScopedPlatformIntentRequiresReference("open-url")).toBe(true);
    expect(pluginScopedPlatformIntentRequiresReference("open-workspace-file")).toBe(true);
    expect(pluginScopedPlatformIntentRequiresReference("copy-text")).toBe(false);
    expect(pluginScopedPlatformIntentRequiresReference("select-file")).toBe(false);
  });
});

describe("platform availability by client", () => {
  it("publishes all intents for the desktop client in catalog order", () => {
    const rows = resolvePluginScopedPlatformIntentAvailability(desktopCapabilities);
    expect(rows.map((row) => [row.intent, row.device, row.available])).toEqual([
      ["copy-text", "client-device", true],
      ["open-url", "client-device", true],
      ["open-workspace-file", "workspace-host", true],
      ["select-file", "workspace-host", true],
    ]);
    for (const row of rows) {
      expect(pluginScopedPlatformIntentAvailabilitySchema.safeParse(row).success).toBe(true);
    }
  });

  it("publishes phone-local selection for the paired mobile client", () => {
    const rows = resolvePluginScopedPlatformIntentAvailability(mobileCapabilities);
    expect(rows.find((row) => row.intent === "select-file")).toEqual({
      available: true,
      device: "client-device",
      intent: "select-file",
    });
    // 手机不能宣告「在桌面宿主上用系统默认应用打开工作区文件」。
    expect(rows.find((row) => row.intent === "open-workspace-file")).toEqual({
      available: false,
      device: "workspace-host",
      intent: "open-workspace-file",
      reason: "workspace-host-requires-desktop-client",
    });
  });

  it("reports the exact capability gap instead of faking success", () => {
    const rows = resolvePluginScopedPlatformIntentAvailability({
      ...desktopCapabilities,
      clipboardText: false,
      openWorkspaceFile: false,
      selectWorkspaceFile: false,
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
    expect(rows.find((row) => row.intent === "select-file")).toEqual({
      available: false,
      device: "workspace-host",
      intent: "select-file",
      reason: "file-selection-unavailable",
    });
    expect(rows.find((row) => row.intent === "open-url")?.available).toBe(true);
  });

  it("declares standalone web unable to write a host-managed selection", () => {
    expect(
      availabilityFor(
        {
          clientKind: "web",
          clipboardText: true,
          openApprovedUrl: true,
          openWorkspaceFile: true,
          selectWorkspaceFile: false,
          selectClientFile: false,
        },
        "select-file",
      ),
    ).toEqual({
      available: false,
      device: "client-device",
      intent: "select-file",
      reason: "client-file-selection-unsupported",
    });
  });
});

describe("intent request validation", () => {
  it("accepts the three shapes a plugin may send", () => {
    expect(parsePluginScopedPlatformIntentRequest({ intent: "copy-text", text: "hello" })).toEqual({
      ok: true,
      request: { intent: "copy-text", text: "hello" },
    });
    expect(
      parsePluginScopedPlatformIntentRequest({
        intent: "open-url",
        referenceId: APPROVED_REFERENCE_ID,
      }),
    ).toEqual({
      ok: true,
      request: { intent: "open-url", referenceId: APPROVED_REFERENCE_ID },
    });
    expect(
      parsePluginScopedPlatformIntentRequest({
        intent: "open-workspace-file",
        referenceId: APPROVED_REFERENCE_ID,
      }),
    ).toMatchObject({ ok: true });
    // 文件选择不消费任何参数：单文件语义，没有 multiple / filters / path。
    expect(parsePluginScopedPlatformIntentRequest({ intent: "select-file" })).toEqual({
      ok: true,
      request: { intent: "select-file" },
    });
  });

  it("rejects plugin-supplied execution parameters as unexpected fields", () => {
    for (const injected of [
      { path: "/etc/passwd" },
      { url: "https://example.test" },
      { command: "curl" },
      { args: ["-s"] },
      { shell: true },
      { cwd: "/tmp" },
      { openWith: "code" },
      { multiple: true },
      { workspacePath: "/work/root" },
      { clientKind: "desktop" },
      { gesture: true },
    ]) {
      for (const intent of ["copy-text", "open-url", "open-workspace-file", "select-file"]) {
        const parsed = parsePluginScopedPlatformIntentRequest({
          intent,
          ...(intent === "copy-text" ? { text: "hello" } : {}),
          ...(intent === "open-url" || intent === "open-workspace-file"
            ? { referenceId: APPROVED_REFERENCE_ID }
            : {}),
          ...injected,
        });
        expect(parsed).toEqual({ ok: false, reason: "unexpected-field" });
      }
    }
  });

  it("only accepts opaque host-issued reference ids", () => {
    for (const referenceId of [
      "/etc/passwd",
      "../../work/root/a.ts",
      "https://example.test/doc",
      "file:///etc/passwd",
      "short",
      `${"a".repeat(PLUGIN_SCOPED_PLATFORM_REFERENCE_ID_MAX_CHARS + 1)}`,
    ]) {
      expect(parsePluginScopedPlatformIntentRequest({ intent: "open-url", referenceId })).toEqual({
        ok: false,
        reason: "invalid-reference",
      });
    }
    expect(isPluginScopedPlatformReferenceId(APPROVED_REFERENCE_ID)).toBe(true);
    // 边界与常量一致：下界 16、上界 128。
    expect(isPluginScopedPlatformReferenceId("a".repeat(15))).toBe(false);
    expect(isPluginScopedPlatformReferenceId("a".repeat(16))).toBe(true);
    expect(
      isPluginScopedPlatformReferenceId("a".repeat(PLUGIN_SCOPED_PLATFORM_REFERENCE_ID_MAX_CHARS)),
    ).toBe(true);
    expect(isPluginScopedPlatformReferenceId("/etc/passwd")).toBe(false);
    expect(isPluginScopedPlatformReferenceId(42)).toBe(false);
  });

  it("keeps file selection to a single file", () => {
    expect(PLUGIN_SCOPED_PLATFORM_SELECTED_FILE_LIMIT).toBe(1);
    // 没有 multiple / files / limit 入参：多文件在契约层就无法表达。
    for (const injected of [{ multiple: true }, { files: 2 }, { limit: 5 }]) {
      expect(
        parsePluginScopedPlatformIntentRequest({ intent: "select-file", ...injected }),
      ).toEqual({ ok: false, reason: "unexpected-field" });
    }
  });

  it("bounds clipboard text and reports unknown intents without guessing", () => {
    expect(parsePluginScopedPlatformIntentRequest({ intent: "copy-text", text: "" })).toEqual({
      ok: false,
      reason: "empty-text",
    });
    expect(
      parsePluginScopedPlatformIntentRequest({
        intent: "copy-text",
        text: "a".repeat(PLUGIN_SCOPED_PLATFORM_CLIPBOARD_MAX_CHARS + 1),
      }),
    ).toEqual({ ok: false, reason: "text-too-large" });
    expect(
      parsePluginScopedPlatformIntentRequest({
        intent: "copy-text",
        text: "a".repeat(PLUGIN_SCOPED_PLATFORM_CLIPBOARD_MAX_CHARS),
      }),
    ).toMatchObject({ ok: true });
    expect(parsePluginScopedPlatformIntentRequest({ intent: "run-command" })).toEqual({
      ok: false,
      reason: "unknown-intent",
    });
    expect(parsePluginScopedPlatformIntentRequest(null)).toEqual({
      ok: false,
      reason: "invalid-payload",
    });
    expect(parsePluginScopedPlatformIntentRequest("open-url")).toEqual({
      ok: false,
      reason: "invalid-payload",
    });
  });
});

describe("resolved target validation", () => {
  it("accepts host-resolved targets for each intent", () => {
    expect(
      parsePluginScopedPlatformResolvedTarget({
        intent: "copy-text",
        device: "client-device",
        text: "hello",
      }),
    ).toMatchObject({ intent: "copy-text" });
    expect(
      parsePluginScopedPlatformResolvedTarget({
        intent: "open-url",
        device: "client-device",
        url: "https://example.test/doc?a=1",
      }),
    ).toEqual({
      intent: "open-url",
      device: "client-device",
      url: "https://example.test/doc?a=1",
    });
    expect(
      parsePluginScopedPlatformResolvedTarget({
        intent: "open-workspace-file",
        device: "workspace-host",
        workspaceKey: "C:/work/root",
        relativePath: "src/a.ts",
      }),
    ).toMatchObject({ relativePath: "src/a.ts" });
  });

  it("never resolves a non-approved url", () => {
    for (const url of [
      "javascript:alert(1)",
      "file:///etc/passwd",
      "data:text/html,<h1>x</h1>",
      "mailto:a@example.test",
      "//example.test/x",
      "/tmp/x",
      "not a url",
      "",
    ]) {
      expect(
        parsePluginScopedPlatformResolvedTarget({
          intent: "open-url",
          device: "client-device",
          url,
        }),
      ).toBeNull();
      expect(resolvePluginScopedPlatformOpenUrl(url)).toBeNull();
    }
    expect(resolvePluginScopedPlatformOpenUrl("http://example.test")).toBe("http://example.test/");
  });

  it("keeps workspace file targets relative to the workspace", () => {
    for (const relativePath of [
      "/etc/passwd",
      "C:\\work\\root\\a.ts",
      "C:relative",
      "\\\\srv\\share\\a.ts",
      "~/a.ts",
      "src/../../secret",
      "src/../a.ts",
      "src/a.ts:stream",
      "",
    ]) {
      expect(
        parsePluginScopedPlatformResolvedTarget({
          intent: "open-workspace-file",
          device: "workspace-host",
          workspaceKey: "/work/root",
          relativePath,
        }),
      ).toBeNull();
    }
  });

  it("pairs the selection device with its source and rejects other devices", () => {
    expect(
      parsePluginScopedPlatformResolvedTarget({
        intent: "select-file",
        device: "workspace-host",
        source: "workspace",
      }),
    ).toEqual({ intent: "select-file", device: "workspace-host", source: "workspace" });
    expect(
      parsePluginScopedPlatformResolvedTarget({
        intent: "select-file",
        device: "client-device",
        source: "client-device",
      }),
    ).toEqual({ intent: "select-file", device: "client-device", source: "client-device" });
    // 手机本机选择不能被解析成工作区选择，反之亦然。
    expect(
      parsePluginScopedPlatformResolvedTarget({
        intent: "select-file",
        device: "workspace-host",
        source: "client-device",
      }),
    ).toBeNull();
    expect(
      parsePluginScopedPlatformResolvedTarget({
        intent: "select-file",
        device: "client-device",
        source: "workspace",
      }),
    ).toBeNull();
    expect(
      parsePluginScopedPlatformResolvedTarget({
        intent: "copy-text",
        device: "workspace-host",
        text: "hello",
      }),
    ).toBeNull();
    expect(
      parsePluginScopedPlatformResolvedTarget({
        intent: "open-workspace-file",
        device: "client-device",
        workspaceKey: "/work/root",
        relativePath: "a.ts",
      }),
    ).toBeNull();
  });
});

describe("intent result validation", () => {
  it("only reports the completion each intent can prove", () => {
    expect(
      parsePluginScopedPlatformIntentResult({ intent: "copy-text", status: "completed" }),
    ).toEqual({ intent: "copy-text", status: "completed" });
    expect(
      parsePluginScopedPlatformIntentResult({ intent: "open-workspace-file", status: "completed" }),
    ).toEqual({ intent: "open-workspace-file", status: "completed" });
    // openExternal 没有完成信号，只能报 dispatched；反向也不接受。
    expect(
      parsePluginScopedPlatformIntentResult({ intent: "open-url", status: "dispatched" }),
    ).toEqual({ intent: "open-url", status: "dispatched" });
    expect(
      parsePluginScopedPlatformIntentResult({ intent: "open-url", status: "completed" }),
    ).toBeNull();
  });

  it("delivers a selected file as a managed reference", () => {
    expect(
      parsePluginScopedPlatformIntentResult({
        intent: "select-file",
        status: "selected",
        reference: {
          referenceId: SELECTION_REFERENCE_ID,
          source: "client-device",
          displayName: "notes.md",
        },
      }),
    ).toMatchObject({ reference: { source: "client-device" } });
    expect(
      parsePluginScopedPlatformIntentResult({
        intent: "select-file",
        status: "selected",
        reference: {
          referenceId: SELECTION_REFERENCE_ID,
          source: "workspace",
          displayName: "a.ts",
        },
      }),
    ).toMatchObject({ reference: { source: "workspace" } });
    // 引用里没有路径字段：多写一个就整帧无效。
    expect(
      pluginScopedPlatformFileReferenceSchema.safeParse({
        referenceId: SELECTION_REFERENCE_ID,
        source: "workspace",
        displayName: "a.ts",
        path: "/work/root/a.ts",
      }).success,
    ).toBe(false);
    expect(
      pluginScopedPlatformFileReferenceSchema.safeParse({
        referenceId: SELECTION_REFERENCE_ID,
        source: "client-device",
        displayName: "../a.ts",
      }).success,
    ).toBe(false);
    expect(
      pluginScopedPlatformFileReferenceSchema.safeParse({
        referenceId: SELECTION_REFERENCE_ID,
        source: "workspace",
        displayName: "a\u0000b",
      }).success,
    ).toBe(false);
  });

  it("separates cancellation from success and failure", () => {
    expect(
      parsePluginScopedPlatformIntentResult({
        intent: "select-file",
        status: "cancelled",
        stage: "selection",
      }),
    ).toEqual({ intent: "select-file", status: "cancelled", stage: "selection" });
    // 手机：已选中本机文件但授权转交没有完成。
    expect(
      parsePluginScopedPlatformIntentResult({
        intent: "select-file",
        status: "cancelled",
        stage: "handover",
      }),
    ).toMatchObject({ stage: "handover" });
    expect(
      parsePluginScopedPlatformIntentResult({ intent: "select-file", status: "cancelled" }),
    ).toBeNull();
    expect(
      parsePluginScopedPlatformIntentResult({
        intent: "copy-text",
        status: "cancelled",
        stage: "selection",
      }),
    ).toBeNull();
    expect(
      parsePluginScopedPlatformIntentResult({
        intent: "open-url",
        status: "selected",
        reference: {
          referenceId: SELECTION_REFERENCE_ID,
          source: "workspace",
          displayName: "a.ts",
        },
      }),
    ).toBeNull();
  });

  it("rejects a selection reference that belongs to another device", () => {
    const desktopSelection = {
      intent: "select-file",
      device: "workspace-host",
      source: "workspace",
    } as const;
    const mobileSelection = {
      intent: "select-file",
      device: "client-device",
      source: "client-device",
    } as const;
    const workspaceReference = {
      referenceId: SELECTION_REFERENCE_ID,
      source: "workspace",
      displayName: "a.ts",
    } as const;
    const phoneReference = {
      referenceId: SELECTION_REFERENCE_ID,
      source: "client-device",
      displayName: "a.ts",
    } as const;
    expect(pluginScopedPlatformSelectionMatchesSource(desktopSelection, workspaceReference)).toBe(
      true,
    );
    expect(pluginScopedPlatformSelectionMatchesSource(mobileSelection, phoneReference)).toBe(true);
    // 手机本机选择不能当成桌面工作区选择，反之亦然。
    expect(pluginScopedPlatformSelectionMatchesSource(desktopSelection, phoneReference)).toBe(
      false,
    );
    expect(pluginScopedPlatformSelectionMatchesSource(mobileSelection, workspaceReference)).toBe(
      false,
    );
  });

  it("carries stable codes for unavailable, rejected and failed outcomes", () => {
    expect(
      parsePluginScopedPlatformIntentResult({
        intent: "open-workspace-file",
        status: "unavailable",
        reason: "workspace-host-requires-desktop-client",
      }),
    ).toMatchObject({ status: "unavailable" });
    expect(
      parsePluginScopedPlatformIntentResult({
        intent: "select-file",
        status: "rejected",
        reason: "client-not-paired",
      }),
    ).toMatchObject({ reason: "client-not-paired" });
    expect(
      parsePluginScopedPlatformIntentResult({
        intent: "select-file",
        status: "rejected",
        reason: "reference-scope-mismatch",
      }),
    ).toMatchObject({ reason: "reference-scope-mismatch" });
    expect(
      parsePluginScopedPlatformIntentResult({
        intent: "select-file",
        status: "failed",
        reason: "file-handover-failed",
      }),
    ).toMatchObject({ reason: "file-handover-failed" });
    // 失败不带 detail：文案、路径与客户端诊断不进入共享帧。
    expect(
      parsePluginScopedPlatformIntentResult({
        intent: "copy-text",
        status: "failed",
        reason: "clipboard-write-failed",
        detail: "denied at /Users/me",
      }),
    ).toBeNull();
    expect(
      parsePluginScopedPlatformIntentResult({
        intent: "copy-text",
        status: "rejected",
        reason: "clipboard-write-failed",
      }),
    ).toBeNull();
    expect(
      parsePluginScopedPlatformIntentResult({
        intent: "copy-text",
        status: "rejected",
        reason: "permission-denied-elsewhere",
      }),
    ).toBeNull();
  });
});

describe("relative path normalization", () => {
  it("collapses redundant segments but never jumps above the workspace", () => {
    expect(normalizePluginScopedPlatformRelativePath("src/a.ts")).toBe("src/a.ts");
    expect(normalizePluginScopedPlatformRelativePath("./src//a.ts")).toBe("src/a.ts");
    expect(normalizePluginScopedPlatformRelativePath("src\\nested\\a.ts")).toBe("src/nested/a.ts");
    expect(normalizePluginScopedPlatformRelativePath("src/../a.ts")).toBeNull();
    expect(normalizePluginScopedPlatformRelativePath("..")).toBeNull();
    expect(normalizePluginScopedPlatformRelativePath("/work/root/a.ts")).toBeNull();
    expect(normalizePluginScopedPlatformRelativePath("C:/work/a.ts")).toBeNull();
    expect(normalizePluginScopedPlatformRelativePath("//srv/share/a.ts")).toBeNull();
    expect(normalizePluginScopedPlatformRelativePath("~/.ssh/id_rsa")).toBeNull();
    expect(normalizePluginScopedPlatformRelativePath("a.ts\u0000")).toBeNull();
    expect(normalizePluginScopedPlatformRelativePath("   ")).toBe("   ");
    expect(normalizePluginScopedPlatformRelativePath(42)).toBeNull();
  });
});
