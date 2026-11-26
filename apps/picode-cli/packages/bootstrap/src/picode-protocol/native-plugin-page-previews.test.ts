import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import {
  computePluginInstallDigest,
  grantPluginCapabilities,
  installLocalPlugin,
  resetPluginInstallViews,
  resolvePluginInstallIdentity,
  revokePluginCapabilities,
} from "@picode/adapters/plugins";
import {
  PLUGIN_UI_PLATFORM_UNTRUSTED_HTML_PREVIEW_CAPABILITY,
  ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
} from "@picode/contracts";
import { createProtocolNativePluginPage } from "./native-plugin-page.js";
import {
  NativePluginRuntimeAuthority,
  resolveHostPluginStorageRoot,
} from "./native-plugin-runtime-authority.js";

const PREVIEW_CAP = {
  id: PLUGIN_UI_PLATFORM_UNTRUSTED_HTML_PREVIEW_CAPABILITY,
  scope: "workspace" as const,
  version: 1,
};

const silentLogger = {
  child: () => silentLogger,
  debug: () => undefined,
  error: () => undefined,
  info: () => undefined,
  warn: () => undefined,
};

async function writeText(filePath: string, content: string): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, content, "utf8");
}

test("untrusted HTML preview enforces capability grant, token separation, LRU eviction and revocation", async () => {
  const root = await mkdtemp(join(tmpdir(), "picode-preview-page-"));
  const storageDir = join(root, "storage");
  const workspacePath = join(root, "workspace");
  const sourceDir = join(root, "plugin-src");
  await mkdir(workspacePath, { recursive: true });

  await writeText(
    join(sourceDir, ".picode-plugin", "plugin.json"),
    JSON.stringify({
      name: "preview-probe",
      version: "0.1.0",
      description: "preview probe",
      contributions: {
        schemaVersion: 1,
        entries: [
          {
            id: "review",
            kind: "ui",
            version: 1,
            slot: "workspace.sidePane.tab",
            scope: "session",
            renderer: "page",
            title: "Design Review",
            page: { entry: "ui/index.html", previewBridge: "ui/bridge.js" },
            capabilities: [PLUGIN_UI_PLATFORM_UNTRUSTED_HTML_PREVIEW_CAPABILITY],
            actions: [],
          },
        ],
      },
    }),
  );
  await writeText(join(sourceDir, "ui", "index.html"), "<!doctype html><html><body>page</body></html>");
  await writeText(join(sourceDir, "ui", "bridge.js"), "window.__bridge = true;\n");
  await writeText(join(sourceDir, "ui", "secret.js"), "window.__secret = true;\n");

  const env = { ...process.env, ZCODE_STORAGE_DIR: storageDir };
  const pluginStorage = resolveHostPluginStorageRoot({ env, workspacePath });
  const installed = await installLocalPlugin({ path: sourceDir, storageRoot: pluginStorage });
  const record = installed.installed[0]!;
  const pluginId = record.id;
  await writeText(
    join(workspacePath, ".PiCode", "config.json"),
    JSON.stringify({ plugins: { enabledPlugins: { [pluginId]: true } } }),
  );

  const authority = new NativePluginRuntimeAuthority({
    env,
    hostId: "host-preview-test",
    logger: silentLogger,
    storageRoot: pluginStorage,
  });
  const gateway = createProtocolNativePluginPage(() => authority);
  const client = {
    connectionAttachmentId: "att-preview",
    connectionGeneration: 1,
    workspace: { workspacePath },
  };
  authority.clientAttachments.attachClient({
    attachmentId: `att-preview#${workspacePath}`,
    connectionGeneration: 1,
    kind: "desktop",
    profile: "desktop-continuous",
    workspaceKey: workspacePath,
  });

  try {
    await authority.prepare({ workspaceKey: workspacePath, workspacePath });

    // 未授予 platform.untrusted-html-preview 时，页面可打开但绝不获得预览能力与 bridge token。
    const openBeforeGrant = await gateway.request({
      ...client,
      kind: "open",
      pluginId,
      contributionId: "review",
      slot: "workspace.sidePane.tab",
    });
    assert.equal(openBeforeGrant.status, "opened");
    if (openBeforeGrant.status !== "opened") return;
    assert.equal(openBeforeGrant.instance.scopedPlatformIntents, undefined);
    assert.equal(openBeforeGrant.instance.previewBridgeToken, undefined);

    const readBeforeGrant = await gateway.request({
      kind: "read",
      instanceId: openBeforeGrant.instance.instanceId,
      token: openBeforeGrant.instance.token,
      relativePath: "ui/index.html",
    });
    assert.equal(readBeforeGrant.status, "resource");
    if (readBeforeGrant.status === "resource") {
      assert.equal(readBeforeGrant.allowUntrustedHtmlPreview, undefined);
    }

    const regDenied = await gateway.request({
      ...client,
      kind: "registerUntrustedHtmlPreview",
      instanceId: openBeforeGrant.instance.instanceId,
      html: "<h1>nope</h1>",
    });
    assert.equal(regDenied.status, "error");

    // 授予能力后重新打开，应获得 intent、previewBridgeToken，且 read 携带 allowUntrustedHtmlPreview。
    await grantPluginCapabilities({
      storageRoot: pluginStorage,
      target: {
        officialMarketplace: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
        record,
        rootPath: record.installPath,
      },
      ui: {
        capabilities: [PREVIEW_CAP],
        expectedInstallDigest: computePluginInstallDigest(record.installPath),
        expectedInstallIdentity: resolvePluginInstallIdentity(record),
        workspaceKey: workspacePath,
      },
    });
    const openAfterGrant = await gateway.request({
      ...client,
      kind: "open",
      pluginId,
      contributionId: "review",
      slot: "workspace.sidePane.tab",
    });
    assert.equal(openAfterGrant.status, "opened");
    if (openAfterGrant.status !== "opened") return;
    const inst = openAfterGrant.instance;
    assert.deepEqual(inst.scopedPlatformIntents, ["untrusted-html-preview"]);
    assert.ok(inst.previewBridgeToken);
    assert.notEqual(inst.previewBridgeToken, inst.token);

    const readAfterGrant = await gateway.request({
      kind: "read",
      instanceId: inst.instanceId,
      token: inst.token,
      relativePath: "ui/index.html",
    });
    assert.equal(readAfterGrant.status, "resource");
    if (readAfterGrant.status === "resource") {
      assert.equal(readAfterGrant.allowUntrustedHtmlPreview, true);
    }

    // 令牌隔离：页面 token 不能读 bridge；bridge token 不能读页面资源。
    const wrongBridgeToken = await gateway.request({
      kind: "readPreview",
      instanceId: inst.instanceId,
      token: inst.token,
      asset: "bridge",
    });
    assert.equal(wrongBridgeToken.status, "error");
    const wrongPageToken = await gateway.request({
      kind: "read",
      instanceId: inst.instanceId,
      token: inst.previewBridgeToken!,
      relativePath: "ui/secret.js",
    });
    assert.equal(wrongPageToken.status, "error");

    // 正确 bridge token 仅返回声明的 ui/bridge.js。
    const bridgeRes = await gateway.request({
      kind: "readPreview",
      instanceId: inst.instanceId,
      token: inst.previewBridgeToken!,
      asset: "bridge",
    });
    assert.equal(bridgeRes.status, "resource");
    if (bridgeRes.status === "resource") {
      assert.equal(bridgeRes.contentType, "text/javascript; charset=utf-8");
      assert.equal(Buffer.from(bridgeRes.base64, "base64").toString("utf8"), "window.__bridge = true;\n");
    }

    // 注册 5 份预览触发 LRU 淘汰：第 1 份应返回 previewGone，第 5 份可读。
    const tokens: string[] = [];
    for (let i = 1; i <= 5; i += 1) {
      const reg = await gateway.request({
        ...client,
        kind: "registerUntrustedHtmlPreview",
        instanceId: inst.instanceId,
        html: `<!doctype html><html><body>v${i}</body></html>`,
      });
      assert.equal(reg.status, "previewRegistered");
      if (reg.status === "previewRegistered") {
        assert.equal(reg.bridgeAssetAvailable, true);
        tokens.push(reg.previewToken);
      }
    }
    assert.deepEqual(
      await gateway.request({
        kind: "readPreview",
        instanceId: inst.instanceId,
        token: tokens[0]!,
        asset: "doc",
      }),
      { status: "previewGone" },
    );

    // 读取当前最旧的 v2 会刷新其 LRU 顺序；再注册 v6 时应淘汰未读过的 v3，而 v2 仍可读。
    const touchV2 = await gateway.request({
      kind: "readPreview",
      instanceId: inst.instanceId,
      token: tokens[1]!,
      asset: "doc",
    });
    assert.equal(touchV2.status, "resource");
    const regV6 = await gateway.request({
      ...client,
      kind: "registerUntrustedHtmlPreview",
      instanceId: inst.instanceId,
      html: "<!doctype html><html><body>v6</body></html>",
    });
    assert.equal(regV6.status, "previewRegistered");
    assert.deepEqual(
      await gateway.request({
        kind: "readPreview",
        instanceId: inst.instanceId,
        token: tokens[2]!,
        asset: "doc",
      }),
      { status: "previewGone" },
    );
    const stillV2 = await gateway.request({
      kind: "readPreview",
      instanceId: inst.instanceId,
      token: tokens[1]!,
      asset: "doc",
    });
    assert.equal(stillV2.status, "resource");

    const latestDoc = await gateway.request({
      kind: "readPreview",
      instanceId: inst.instanceId,
      token: tokens[4]!,
      asset: "doc",
    });
    assert.equal(latestDoc.status, "resource");
    if (latestDoc.status === "resource") {
      assert.equal(latestDoc.contentType, "text/html; charset=utf-8");
      assert.equal(
        Buffer.from(latestDoc.base64, "base64").toString("utf8"),
        "<!doctype html><html><body>v5</body></html>",
      );
    }

    // 撤销权限后立即拒绝 doc 与 bridge 读取并清空预览。
    await revokePluginCapabilities({
      pluginId,
      storageRoot: pluginStorage,
      uiCapabilityIds: [PREVIEW_CAP.id],
      workspaceKey: workspacePath,
    });
    await authority.revalidateRevokedGrants(pluginId, pluginStorage);
    const afterRevokeDoc = await gateway.request({
      kind: "readPreview",
      instanceId: inst.instanceId,
      token: tokens[4]!,
      asset: "doc",
    });
    assert.equal(afterRevokeDoc.status, "error");
    const afterRevokeBridge = await gateway.request({
      kind: "readPreview",
      instanceId: inst.instanceId,
      token: inst.previewBridgeToken!,
      asset: "bridge",
    });
    assert.equal(afterRevokeBridge.status, "error");
  } finally {
    await gateway.dispose();
    await authority.dispose();
    resetPluginInstallViews();
    await rm(root, { force: true, recursive: true });
  }
});
