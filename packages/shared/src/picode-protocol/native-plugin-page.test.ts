import { describe, expect, it } from "vitest";
import {
  ZCODE_NATIVE_PLUGIN_PAGE_CONTROL_STATUS,
  zcodeNativePluginPageControlResultSchema,
  zcodeNativePluginPageParamsSchema,
  zcodeNativePluginPageQueryApiParamsSchema,
  zcodeNativePluginPageReadPreviewSchema,
  zcodeNativePluginPageResultSchema,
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

describe("page-bound API queries", () => {
  const query = { kind: "capability", id: "session.read", versions: [2, 1] };
  const operation = { kind: "queryApi", ...target, workspace: privateTarget.workspace, query };
  it("accepts bounded versions without an author-supplied owner, grant or session target", () => {
    expect(accepts(zcodeNativePluginPageTargetSchema, operation)).toBe(true);
    expect(accepts(zcodeNativePluginPageQueryApiParamsSchema, { ...privateTarget, ...operation })).toBe(true);
    expect(accepts(zcodeNativePluginPageParamsSchema, { ...privateTarget, ...operation })).toBe(false);
    for (const extra of [{ sessionId: "other" }, { workspaceKey: "other" }, { gesture: true }]) {
      expect(accepts(zcodeNativePluginPageTargetSchema, { ...operation, ...extra })).toBe(false);
      expect(accepts(zcodeNativePluginPageTargetSchema, { ...operation, query: { ...query, ...extra } })).toBe(false);
    }
    for (const versions of [[], [0], [1, 1], Array.from({ length: 9 }, (_, i) => i + 1)]) {
      expect(accepts(zcodeNativePluginPageTargetSchema, { ...operation, query: { ...query, versions } })).toBe(false);
    }
    expect(accepts(zcodeNativePluginPageControlResultSchema, {
      status: "apiAvailability", availability: { status: "available" },
    })).toBe(false);
  });
});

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
    expect(accepts(schema, opened({ scopedPlatformIntents: ["copy-text", "select-file", "open-workspace-file", "untrusted-html-preview"], previewBridgeToken: "b".repeat(43) }))).toBe(true);
    expect(accepts(schema, opened({ scopedPlatformIntents: ["copy-text", "copy-text"] }))).toBe(false);
    expect(accepts(schema, opened({ scopedPlatformIntents: [] }))).toBe(false);
  });

  it("validates registerUntrustedHtmlPreview, readPreview and previewGone", () => {
    const reg = {
      kind: "registerUntrustedHtmlPreview",
      instanceId: "page-1",
      workspace: privateTarget.workspace,
      html: "<!doctype html><html><body>hi</body></html>",
    };
    expect(accepts(zcodeNativePluginPageTargetSchema, reg)).toBe(true);
    expect(accepts(zcodeNativePluginPageParamsSchema, {
      ...reg,
      connectionAttachmentId: "att-1",
      connectionGeneration: 1,
    })).toBe(true);
    expect(ZCODE_NATIVE_PLUGIN_PAGE_CONTROL_STATUS.registerUntrustedHtmlPreview).toBe("previewRegistered");
    expect(
      accepts(zcodeNativePluginPageControlResultSchema, {
        status: "previewRegistered",
        previewToken: "c".repeat(43),
        generation: 1,
        bridgeAssetAvailable: true,
      }),
    ).toBe(true);
    expect(
      accepts(zcodeNativePluginPageReadPreviewSchema, {
        kind: "readPreview",
        instanceId: "page-1",
        token: "c".repeat(43),
        asset: "doc",
      }),
    ).toBe(true);
    expect(
      accepts(zcodeNativePluginPageReadPreviewSchema, {
        kind: "readPreview",
        instanceId: "page-1",
        token: "b".repeat(43),
        asset: "bridge",
      }),
    ).toBe(true);
    expect(accepts(zcodeNativePluginPageResultSchema, { status: "previewGone" })).toBe(true);
    expect(
      accepts(zcodeNativePluginPageResultSchema, {
        status: "resource",
        contentType: "text/html; charset=utf-8",
        contentLength: 2,
        base64: Buffer.from("hi").toString("base64"),
        allowUntrustedHtmlPreview: true,
      }),
    ).toBe(true);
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
