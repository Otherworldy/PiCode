import { describe, expect, it } from "vitest";
import {
  NATIVE_PLUGIN_GUI_MAX_PARAMS_BYTES,
  NATIVE_PLUGIN_GUI_RESERVED_INPUT_KEYS,
  NATIVE_PLUGIN_GUI_SLOTS,
  ZCODE_NATIVE_PLUGIN_GUI_RESULT_STATUS,
  zcodeNativePluginGuiParamsSchema,
  zcodeNativePluginGuiResultSchema,
  zcodeNativePluginGuiTargetSchema,
} from "./native-plugin-gui.js";

const workspace = { workspacePath: "/workspace/demo" };
const accepts = (schema: { safeParse(v: unknown): { success: boolean } }, v: unknown) =>
  schema.safeParse(v).success;

describe("nativePlugin/gui protocol schemas", () => {
  it("validates listContributions, subscribeSurface, call, openSurface, resolveInteraction", () => {
    expect(
      accepts(zcodeNativePluginGuiTargetSchema, {
        kind: "listContributions",
        workspace,
        sessionId: "s-1",
        slot: "workspace.bottomPane.tab",
      }),
    ).toBe(true);
    expect(
      accepts(zcodeNativePluginGuiTargetSchema, {
        kind: "subscribeSurface",
        workspace,
        pluginId: "picode-process@picode-local",
        surfaceId: "process-panel",
        sessionId: "s-1",
        sinceStateRevision: 0,
      }),
    ).toBe(true);
    expect(
      accepts(zcodeNativePluginGuiTargetSchema, {
        kind: "call",
        workspace,
        pluginId: "picode-process@picode-local",
        method: "kill",
        sessionId: "s-1",
        commandId: "cmd-1",
        params: { id: "proc-1" },
        frozenContext: { messageId: "m-1", toolCallId: "t-1", filePath: "src/index.ts" },
      }),
    ).toBe(true);
    expect(
      accepts(zcodeNativePluginGuiTargetSchema, {
        kind: "openSurface",
        workspace,
        pluginId: "picode-process@picode-local",
        surfaceId: "process-panel",
        sessionId: "s-1",
        params: { processId: "proc-1" },
      }),
    ).toBe(true);
    expect(
      accepts(zcodeNativePluginGuiTargetSchema, {
        kind: "resolveInteraction",
        workspace,
        pluginId: "ask@picode-local",
        sessionId: "s-1",
        interactionId: "int-1",
        outcome: "submitted",
        values: { choice: "A" },
      }),
    ).toBe(true);
    expect(NATIVE_PLUGIN_GUI_SLOTS).toHaveLength(31);
    expect(NATIVE_PLUGIN_GUI_SLOTS).not.toContain("session.panel");
    expect(NATIVE_PLUGIN_GUI_SLOTS).not.toContain("workspace.todos.actions");
    expect(NATIVE_PLUGIN_GUI_SLOTS).toContain("session.composer.modelMenu");
    expect(accepts(zcodeNativePluginGuiTargetSchema, {
      kind: "listContributions", workspace, slot: "session.composer.modelPopup",
    })).toBe(true);
    expect(ZCODE_NATIVE_PLUGIN_GUI_RESULT_STATUS.call).toBe("called");
  });

  it("accepts a version-bound session mount, and rejects a missing identity or a caller-supplied lease", () => {
    const mount = { kind: "observeSessionSurface", action: "retain", workspace, sessionId: "s", pluginId: "demo",
      contributionId: "history", viewId: "view", mountId: "mount" };
    expect(accepts(zcodeNativePluginGuiTargetSchema, mount)).toBe(true);
    expect(accepts(zcodeNativePluginGuiTargetSchema, { ...mount, action: "release" })).toBe(true);
    for (const field of ["sessionId", "viewId", "mountId"]) {
      expect(accepts(zcodeNativePluginGuiTargetSchema, { ...mount, [field]: undefined })).toBe(false);
    }
    expect(accepts(zcodeNativePluginGuiTargetSchema, { ...mount, leaseId: "caller" })).toBe(false);
  });

  it("rejects host-owned reserved keys inside plugin call params and interaction values", () => {
    for (const reserved of NATIVE_PLUGIN_GUI_RESERVED_INPUT_KEYS) {
      expect(
        accepts(zcodeNativePluginGuiTargetSchema, {
          kind: "call",
          workspace,
          pluginId: "p@local",
          method: "run",
          commandId: "cmd-1",
          params: { [reserved]: "spoofed" },
        }),
      ).toBe(false);
      expect(
        accepts(zcodeNativePluginGuiTargetSchema, {
          kind: "call",
          workspace,
          pluginId: "p@local",
          method: "run",
          commandId: "cmd-1",
          params: { nested: { [reserved]: "spoofed" } },
        }),
      ).toBe(false);
    }
  });

  it("rejects escaping filePath in frozenContext and oversized params", () => {
    for (const badPath of ["../secret", "/etc/passwd", "C:\\Windows\\system32", "a/../../b"]) {
      expect(
        accepts(zcodeNativePluginGuiTargetSchema, {
          kind: "call",
          workspace,
          pluginId: "p@local",
          method: "open",
          commandId: "cmd-1",
          frozenContext: { filePath: badPath },
        }),
      ).toBe(false);
    }
    expect(
      accepts(zcodeNativePluginGuiTargetSchema, {
        kind: "call",
        workspace,
        pluginId: "p@local",
        method: "big",
        commandId: "cmd-1",
        params: { blob: "x".repeat(NATIVE_PLUGIN_GUI_MAX_PARAMS_BYTES + 1) },
      }),
    ).toBe(false);
  });

  it("requires Host attachment metadata on private stdio params and rejects extra fields", () => {
    const operation = { kind: "listContributions", workspace } as const;
    expect(accepts(zcodeNativePluginGuiParamsSchema, { operation })).toBe(false);
    expect(
      accepts(zcodeNativePluginGuiParamsSchema, {
        attachmentId: "att-1",
        clientKind: "desktop",
        connectionGeneration: 1,
        workspace: { workspacePath: workspace.workspacePath, workspaceKey: workspace.workspacePath },
        operation,
      }),
    ).toBe(true);
    expect(
      accepts(zcodeNativePluginGuiParamsSchema, {
        attachmentId: "att-1",
        clientKind: "mobile",
        connectionGeneration: 1,
        workspace: { workspacePath: workspace.workspacePath, workspaceKey: workspace.workspacePath },
        operation,
        spoofedPrincipal: "admin",
      }),
    ).toBe(false);
  });

  it("validates structured call results and surface state snapshots", () => {
    expect(
      accepts(zcodeNativePluginGuiResultSchema, {
        status: "called",
        commandId: "cmd-1",
        outcome: "ok",
        data: { lines: ["line 1", "line 2"] },
      }),
    ).toBe(true);
    expect(
      accepts(zcodeNativePluginGuiResultSchema, {
        status: "surfaceState",
        pluginId: "picode-process@picode-local",
        surfaceId: "process-panel",
        stateRevision: 3,
        state: { running: 2 },
        streams: [{ streamId: "p1", watermark: "wm_1", reset: true, text: "hello\n" }],
        pendingInteractions: [],
      }),
    ).toBe(true);
    expect(
      accepts(zcodeNativePluginGuiResultSchema, {
        status: "contributions",
        contributions: [],
        modes: [
          {
            pluginId: "picode-plan@picode-local",
            contributionId: "plan-mode",
            modeId: "plan",
            title: "Plan",
            titleI18n: { "en-US": "Plan", "zh-CN": "计划" },
            description: "Plan before changing code",
            descriptionI18n: { "en-US": "Plan before changing code", "zh-CN": "先规划再改代码" },
            icon: "lightbulb",
            exclusive: true,
            exclusiveGroup: "session-mode",
            slashCommand: "plan",
          },
        ],
      }),
    ).toBe(true);
  });
});
