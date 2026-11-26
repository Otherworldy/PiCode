import { describe, expect, it } from "vitest";
import {
  ZCODE_NATIVE_PLUGIN_PAGE_CONTROL_STATUS,
  zcodeNativePluginPageControlResultSchema,
  zcodeNativePluginPageParamsSchema,
  zcodeNativePluginPageTargetSchema,
} from "./native-plugin-page.js";

const target = { instanceId: "page-1" };
const privateTarget = {
  ...target,
  connectionAttachmentId: "attachment-1",
  connectionGeneration: 2,
  workspace: { workspacePath: "/fixture" },
};

const accepts = (schema: { safeParse(value: unknown): { success: boolean } }, value: unknown) =>
  schema.safeParse(value).success;

describe("native plugin page open and platform intents", () => {
  const instance = {
    contributionId: "board",
    entry: "app/index.html",
    generation: 1,
    instanceId: "page-1",
    pluginId: "probe@local",
    token: "a".repeat(43),
  };
  const opened = (overrides: Record<string, unknown> = {}) => ({
    instance: { ...instance, ...overrides },
    status: "opened",
  });

  it("opens isolated pages for any unified panel or section slot", () => {
    for (const slot of ["app.mainView", "workspace.sidePane.tab", "workspace.bottomPane.tab", "session.tool.renderer"]) {
      expect(
        accepts(zcodeNativePluginPageTargetSchema, {
          kind: "open",
          workspace: privateTarget.workspace,
          pluginId: "probe@local",
          contributionId: "board",
          slot,
          sessionId: "s-1",
        }),
      ).toBe(true);
    }
  });

  it("keeps the opened handle valid and validates scopedPlatformIntents", () => {
    const schema = zcodeNativePluginPageControlResultSchema;
    expect(accepts(schema, opened())).toBe(true);
    expect(accepts(schema, opened({ scopedPlatformIntents: ["copy-text", "select-file", "open-workspace-file"] }))).toBe(true);
    expect(accepts(schema, opened({ scopedPlatformIntents: ["copy-text", "copy-text"] }))).toBe(false);
    expect(accepts(schema, opened({ scopedPlatformIntents: [] }))).toBe(false);
  });

  it("validates recheckCopyText and settings page controls", () => {
    const recheck = { kind: "recheckCopyText", instanceId: "page-1", workspace: privateTarget.workspace };
    expect(accepts(zcodeNativePluginPageTargetSchema, recheck)).toBe(true);
    expect(accepts(zcodeNativePluginPageTargetSchema, { ...recheck, text: "hello" })).toBe(false);
    expect(accepts(zcodeNativePluginPageParamsSchema, {
      ...recheck,
      connectionAttachmentId: "att-1",
      connectionGeneration: 1,
    })).toBe(true);
    expect(ZCODE_NATIVE_PLUGIN_PAGE_CONTROL_STATUS.recheckCopyText).toBe("copyTextRecheck");
    expect(accepts(zcodeNativePluginPageControlResultSchema, { status: "copyTextRecheck", authorized: true })).toBe(true);

    const openSettings = {
      kind: "openSettingsPage",
      workspace: privateTarget.workspace,
      installedPluginId: "probe@local",
      contributionId: "settings",
      viewId: "v1",
    };
    expect(accepts(zcodeNativePluginPageTargetSchema, openSettings)).toBe(true);
    expect(
      accepts(zcodeNativePluginPageTargetSchema, {
        kind: "configureSettingsPage",
        workspace: privateTarget.workspace,
        instanceId: "page-1",
        scope: "user",
        options: { region: "test" },
      }),
    ).toBe(true);
  });
});
