/**
 * 原生插件页面资源解析器（task 2.3 Host 资源切片）验收。
 *
 * 覆盖 `docs/specs/picode-native-plugin-page-assets.md`：
 * - 只从绑定捕获的不可变安装副本交付声明页面的有界资源，并返回真实内容类型；
 * - 路径归一、扩展名白名单、内容签名、字节预算与统一拒绝；
 * - 读取前后复核绑定、附件与当前装配代次，撤权/重装/附件换代不交付在途字节；
 * - 不提供目录列表、任意文件读取或包外访问。
 *
 * 运行（仓库根目录）：
 * `pnpm exec tsx --test apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-page-assets.test.ts`
 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import {
  computePluginInstallDigest,
  grantPluginCapabilities,
  listInstalledPluginRecords,
  resetPluginInstallViews,
  resolvePluginInstallIdentity,
  revokePluginCapabilities,
  type InstalledPluginRecord,
} from "@picode/adapters/plugins";
import { ZCODE_OFFICIAL_PLUGIN_MARKETPLACE } from "@picode/contracts";
import type { NativePluginBinding, NativePluginGrantTarget } from "@picode/pi-host";
import {
  NATIVE_PLUGIN_PAGE_ASSET_DENIED_MESSAGE,
  NATIVE_PLUGIN_PAGE_ASSET_ERROR_CODE,
  NativePluginPageAssetResolver,
  type NativePluginPageAssetRequest,
} from "./native-plugin-page-assets.js";
import {
  NativePluginRuntimeAuthority,
  resolveHostPluginStorageRoot,
} from "./native-plugin-runtime-authority.js";
import type { NativePluginRuntimeAssetRequest } from "./native-plugin-runtime-contract.js";

const WORKSPACE_KEY = "D:/work/page-assets";
const PLUGIN_NAME = "page-assets";
const MARKETPLACE = "fixture-market";
const CONTRIBUTION_ID = "page";
const CAPABILITY = { id: "plugin.settings.read", scope: "workspace", version: 1 } as const;
const TARGET: NativePluginGrantTarget = {
  family: "capability",
  id: CAPABILITY.id,
  version: CAPABILITY.version,
};
const PAGE_ENTRY = "ui/index.html";
const INDEX_HTML =
  '<!doctype html><title>page</title><script type="module" src="./app.js"></script>\n';
const OTHER_HTML = '<!doctype html><title>other page</title>\n';
const APP_JS = "export const value = 1;\n";
const APP_CSS = "body { color: #111; }\n";
const DATA_JSON = '{"value":1}\n';
const ICON_SVG = '<svg xmlns="http://www.w3.org/2000/svg"></svg>\n';
const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const WOFF2_BYTES = Buffer.concat([Buffer.from("wOF2", "latin1"), Buffer.alloc(12)]);
const WASM_BYTES = Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
const OVERSIZE_JS = `export const value = "${"x".repeat(64)}";\n`;

const BASE_FILES: Readonly<Record<string, string | Uint8Array>> = {
  "docs/extra.html": "<!doctype html><title>outside surface</title>\n",
  "index.html": "<!doctype html><title>root</title>\n",
  "other/index.html": OTHER_HTML,
  "ui/app.css": APP_CSS,
  "ui/app.js": APP_JS,
  "ui/data.json": DATA_JSON,
  "ui/disguised.html": PNG_BYTES,
  "ui/fake.png": "not a png\n",
  "ui/font.woff2": WOFF2_BYTES,
  "ui/icon.svg": ICON_SVG,
  "ui/index.html": INDEX_HTML,
  "ui/invalid.json": "{not json\n",
  "ui/module.wasm": WASM_BYTES,
  "ui/oversize.js": OVERSIZE_JS,
  "ui/pixel.png": PNG_BYTES,
};

const silentLogger = {
  child: () => silentLogger,
  debug: () => undefined,
  error: () => undefined,
  info: () => undefined,
  warn: () => undefined,
};

interface Harness {
  attachmentId: string;
  authority: NativePluginRuntimeAuthority;
  binding: NativePluginBinding;
  installPath: string;
  pluginId: string;
  pluginStorage: string;
  reimportGeneration: (generation: string) => Promise<void>;
  root: string;
  workspacePath: string;
}

async function writeInstallTree(input: {
  files: Readonly<Record<string, string | Uint8Array>>;
  installPath: string;
}): Promise<void> {
  await mkdir(join(input.installPath, ".picode-plugin"), { recursive: true });
  await writeFile(
    join(input.installPath, ".picode-plugin", "plugin.json"),
    JSON.stringify({
      contributions: {
        entries: [
          {
            capabilities: [CAPABILITY.id],
            id: CONTRIBUTION_ID,
            kind: "ui",
            page: { entry: PAGE_ENTRY },
            renderer: "page",
            scope: CAPABILITY.scope,
            slot: "settings.page",
            version: 1,
          },
          {
            capabilities: [CAPABILITY.id],
            id: "other",
            kind: "ui",
            page: { entry: "other/index.html" },
            renderer: "page",
            scope: CAPABILITY.scope,
            slot: "settings.page",
            version: 1,
          },
        ],
        schemaVersion: 1,
      },
      name: PLUGIN_NAME,
      version: "1.0.0",
    }),
  );
  for (const [relativePath, content] of Object.entries(input.files)) {
    const target = join(input.installPath, relativePath);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content);
  }
}

async function writeRecords(
  pluginStorage: string,
  records: readonly InstalledPluginRecord[],
): Promise<void> {
  await mkdir(pluginStorage, { recursive: true });
  await writeFile(
    join(pluginStorage, "installed_plugins.json"),
    JSON.stringify({ plugins: records, version: 1 }),
  );
}

async function writeWorkspaceConfig(workspacePath: string, pluginId: string): Promise<void> {
  await mkdir(join(workspacePath, ".PiCode"), { recursive: true });
  await writeFile(
    join(workspacePath, ".PiCode", "config.json"),
    JSON.stringify({ plugins: { enabledPlugins: { [pluginId]: true } } }),
  );
}

/** 真实存盘授权：摘要与安装实例身份由宿主按安装记录重算，测试不伪造授权字段。 */
async function grantCapability(input: {
  installPath: string;
  pluginId: string;
  pluginStorage: string;
  record: InstalledPluginRecord;
}): Promise<void> {
  await grantPluginCapabilities({
    storageRoot: input.pluginStorage,
    target: {
      officialMarketplace: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
      record: input.record,
      rootPath: input.installPath,
    },
    ui: {
      capabilities: [CAPABILITY],
      expectedInstallDigest: computePluginInstallDigest(input.installPath),
      expectedInstallIdentity: resolvePluginInstallIdentity(input.record),
      workspaceKey: WORKSPACE_KEY,
    },
  });
}

async function createHarness(root: string): Promise<Harness> {
  const workspacePath = join(root, "workspace");
  const storageRoot = join(root, "store");
  const env = {
    HOME: join(root, "home"),
    PI_CODING_AGENT_DIR: join(root, "agent"),
    USERPROFILE: join(root, "home"),
    ZCODE_DESKTOP_HOME_DIR: join(root, "home"),
    ZCODE_STORAGE_DIR: storageRoot,
  };
  await Promise.all([
    mkdir(env.HOME, { recursive: true }),
    mkdir(env.PI_CODING_AGENT_DIR, { recursive: true }),
  ]);
  const pluginStorage = resolveHostPluginStorageRoot({ env, workingDirectory: workspacePath });
  const pluginId = `${PLUGIN_NAME}@${MARKETPLACE}`;
  const installPath = join(root, "installs", PLUGIN_NAME);
  await writeInstallTree({ files: BASE_FILES, installPath });
  const record = (generation: string): InstalledPluginRecord => ({
    id: pluginId,
    installGeneration: generation,
    installPath,
    installedAt: new Date(0).toISOString(),
    marketplace: MARKETPLACE,
    name: PLUGIN_NAME,
    scope: "user",
    source: { source: "url", type: "zip" },
    version: "1.0.0",
  });
  await writeRecords(pluginStorage, [record("generation-1")]);
  await writeWorkspaceConfig(workspacePath, pluginId);
  await grantCapability({
    installPath,
    pluginId,
    pluginStorage,
    record: record("generation-1"),
  });
  const authority = new NativePluginRuntimeAuthority({
    env,
    logger: silentLogger as never,
    storageRoot: pluginStorage,
  });
  await authority.prepare({ workspaceKey: WORKSPACE_KEY, workspacePath });
  const attachmentId = "desktop-connection-1";
  authority.clientAttachments.attachClient({
    attachmentId,
    connectionGeneration: 1,
    kind: "desktop",
    profile: "desktop-continuous",
    workspaceKey: WORKSPACE_KEY,
  });
  const binding = authority.issueBinding({
    attachmentId,
    contributionId: CONTRIBUTION_ID,
    pluginId,
    scope: { kind: "workspace", workspaceKey: WORKSPACE_KEY },
    target: TARGET,
  });
  return {
    attachmentId,
    authority,
    binding,
    installPath,
    pluginId,
    pluginStorage,
    root,
    workspacePath,
    async reimportGeneration(generation) {
      await writeRecords(pluginStorage, [record(generation)]);
    },
  };
}

async function withHarness(run: (harness: Harness) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "picode-page-assets-"));
  let harness: Harness | undefined;
  try {
    harness = await createHarness(root);
    await run(harness);
  } finally {
    await harness?.authority.dispose();
    await resetPluginInstallViews();
    await rm(root, { force: true, recursive: true });
  }
}

function request(
  binding: NativePluginBinding,
  relativePath: string,
  extra: Partial<NativePluginPageAssetRequest> = {},
): NativePluginPageAssetRequest {
  return { binding, contributionId: CONTRIBUTION_ID, relativePath, ...extra };
}

function issueBinding(harness: Harness, contributionId: string): NativePluginBinding {
  return harness.authority.issueBinding({
    attachmentId: harness.attachmentId,
    contributionId,
    pluginId: harness.pluginId,
    scope: { kind: "workspace", workspaceKey: WORKSPACE_KEY },
    target: TARGET,
  });
}

async function assertDenied(promise: Promise<unknown>): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.equal((error as { code?: unknown }).code, NATIVE_PLUGIN_PAGE_ASSET_ERROR_CODE);
    assert.equal((error as Error).message, NATIVE_PLUGIN_PAGE_ASSET_DENIED_MESSAGE);
    return true;
  });
}

test("serves declared page assets from the captured install copy", async () => {
  await withHarness(async (harness) => {
    const resolver = new NativePluginPageAssetResolver({ runtime: harness.authority });
    const html = await resolver.read(request(harness.binding, PAGE_ENTRY));
    assert.equal(html.contentType, "text/html; charset=utf-8");
    assert.equal(html.contentLength, Buffer.byteLength(INDEX_HTML));
    assert.equal(Buffer.from(html.bytes).toString("utf8"), INDEX_HTML);

    const normalized = await resolver.read(request(harness.binding, "./ui/app.js"));
    assert.equal(normalized.contentType, "text/javascript; charset=utf-8");
    assert.equal(Buffer.from(normalized.bytes).toString("utf8"), APP_JS);

    // 就地改写安装树：交付的仍是该代私有副本的字节。
    await writeFile(join(harness.installPath, PAGE_ENTRY), "<!doctype html><title>changed</title>");
    const stable = await resolver.read(request(harness.binding, PAGE_ENTRY));
    assert.equal(Buffer.from(stable.bytes).toString("utf8"), INDEX_HTML);
  });
});

test("maps only allowlisted page content types and rejects disguised bytes", async () => {
  await withHarness(async (harness) => {
    const resolver = new NativePluginPageAssetResolver({ runtime: harness.authority });
    const cases: ReadonlyArray<readonly [string, string]> = [
      ["ui/app.css", "text/css; charset=utf-8"],
      ["ui/data.json", "application/json; charset=utf-8"],
      ["ui/icon.svg", "image/svg+xml"],
      ["ui/pixel.png", "image/png"],
      ["ui/font.woff2", "font/woff2"],
      ["ui/module.wasm", "application/wasm"],
    ];
    for (const [relativePath, contentType] of cases) {
      const asset = await resolver.read(request(harness.binding, relativePath));
      assert.equal(asset.contentType, contentType, relativePath);
    }
    const other = await resolver.read(
      request(issueBinding(harness, "other"), "other/index.html", { contributionId: "other" }),
    );
    assert.equal(Buffer.from(other.bytes).toString("utf8"), OTHER_HTML);
    await assertDenied(resolver.read(request(harness.binding, "ui/disguised.html")));
    await assertDenied(resolver.read(request(harness.binding, "ui/fake.png")));
    await assertDenied(resolver.read(request(harness.binding, "ui/invalid.json")));
  });
});

test("denies traversal, unsupported types and out-of-surface assets uniformly", async () => {
  await withHarness(async (harness) => {
    const resolver = new NativePluginPageAssetResolver({ runtime: harness.authority });
    const deniedPaths = [
      "../outside.html",
      "/etc/passwd",
      "C:/windows/system32/drivers/etc/hosts",
      "ui/../../outside.html",
      `ui/index.html${String.fromCharCode(0)}`,
      "ui/index.html?x=1",
      "ui/index.html#x",
      "ui/notes.md",
      "ui/no-extension",
      "docs/extra.html",
      "index.html",
      "ui/missing.html",
      "",
      `${"ui/".repeat(200)}index.html`,
    ];
    for (const relativePath of deniedPaths) {
      await assertDenied(resolver.read(request(harness.binding, relativePath)));
    }
    await assertDenied(
      resolver.read({ ...request(harness.binding, PAGE_ENTRY), contributionId: "missing" }),
    );
    await assertDenied(
      resolver.read({
        ...request(harness.binding, PAGE_ENTRY),
        scope: { kind: "workspace", workspaceKey: "D:/work/other" },
      }),
    );
    await assertDenied(
      resolver.read({
        ...request(harness.binding, PAGE_ENTRY),
        binding: { ...harness.binding },
      }),
    );
    const otherBinding = issueBinding(harness, "other");
    await assertDenied(
      resolver.read(request(otherBinding, PAGE_ENTRY, { contributionId: "other" })),
    );
    await assertDenied(
      resolver.read({
        ...request(harness.binding, "other/index.html"),
        contributionId: "other",
      }),
    );
  });
});

test("does not expose files outside the install copy", async () => {
  await withHarness(async (harness) => {
    const secret = join(harness.root, "secret.html");
    await writeFile(secret, "<!doctype html><title>secret</title>\n");
    const resolver = new NativePluginPageAssetResolver({ runtime: harness.authority });
    await assertDenied(resolver.read(request(harness.binding, "../secret.html")));
    await assertDenied(resolver.read(request(harness.binding, secret)));
  });
});

test("denies assets above the resolver byte budget before returning them", async () => {
  await withHarness(async (harness) => {
    const resolver = new NativePluginPageAssetResolver({
      maxBytes: 32,
      runtime: harness.authority,
    });
    await assertDenied(resolver.read(request(harness.binding, "ui/oversize.js")));
    await assertDenied(resolver.read(request(harness.binding, "ui/app.js", { maxBytes: 1 })));
    const small = await resolver.read(request(harness.binding, "ui/app.js"));
    assert.ok(small.contentLength <= 32);
  });
});

test("revalidates the binding after the bytes are read", async () => {
  await withHarness(async (harness) => {
    const runtime = {
      authority: harness.authority.authority,
      generationSnapshotForBinding: (binding: NativePluginBinding) =>
        harness.authority.generationSnapshotForBinding(binding),
      async readAsset(input: NativePluginRuntimeAssetRequest) {
        const bytes = await harness.authority.readAsset(input);
        // 读取已完成、交付复核之前附件换代：在途字节不能交付。
        harness.authority.clientAttachments.detachClient(harness.attachmentId, 1);
        return bytes;
      },
    };
    const resolver = new NativePluginPageAssetResolver({ runtime });
    await assertDenied(resolver.read(request(harness.binding, PAGE_ENTRY)));
  });
});

test("revalidates the install generation after the bytes are read", async () => {
  await withHarness(async (harness) => {
    const runtime = {
      authority: harness.authority.authority,
      generationSnapshotForBinding: (binding: NativePluginBinding) =>
        harness.authority.generationSnapshotForBinding(binding),
      async readAsset(input: NativePluginRuntimeAssetRequest) {
        const bytes = await harness.authority.readAsset(input);
        // 读取已完成、交付复核之前安装换代：在途字节不能交付。
        await harness.reimportGeneration("generation-2");
        await harness.authority.invalidate();
        return bytes;
      },
    };
    const resolver = new NativePluginPageAssetResolver({ runtime });
    await assertDenied(resolver.read(request(harness.binding, PAGE_ENTRY)));
  });
});

test("denies the next request after the stored grant is revoked", async () => {
  await withHarness(async (harness) => {
    const resolver = new NativePluginPageAssetResolver({ runtime: harness.authority });
    const before = await resolver.read(request(harness.binding, PAGE_ENTRY));
    assert.equal(Buffer.from(before.bytes).toString("utf8"), INDEX_HTML);

    await revokePluginCapabilities({
      pluginId: harness.pluginId,
      storageRoot: harness.pluginStorage,
      uiCapabilityIds: [CAPABILITY.id],
      workspaceKey: WORKSPACE_KEY,
    });
    await assertDenied(resolver.read(request(harness.binding, PAGE_ENTRY)));
  });
});

test("denies the old binding after an install generation change and serves a new one", async () => {
  await withHarness(async (harness) => {
    const resolver = new NativePluginPageAssetResolver({ runtime: harness.authority });
    await resolver.read(request(harness.binding, PAGE_ENTRY));

    await harness.reimportGeneration("generation-2");
    await assertDenied(resolver.read(request(harness.binding, PAGE_ENTRY)));

    const [record] = listInstalledPluginRecords(harness.pluginStorage);
    assert.ok(record, "expected the reimported install record");
    await grantCapability({
      installPath: harness.installPath,
      pluginId: harness.pluginId,
      pluginStorage: harness.pluginStorage,
      record,
    });
    await harness.authority.prepare({
      workspaceKey: WORKSPACE_KEY,
      workspacePath: harness.workspacePath,
    });
    await assertDenied(resolver.read(request(harness.binding, PAGE_ENTRY)));

    const next = harness.authority.issueBinding({
      attachmentId: harness.attachmentId,
      contributionId: CONTRIBUTION_ID,
      pluginId: harness.pluginId,
      scope: { kind: "workspace", workspaceKey: WORKSPACE_KEY },
      target: TARGET,
    });
    const asset = await resolver.read(request(next, PAGE_ENTRY));
    assert.equal(Buffer.from(asset.bytes).toString("utf8"), INDEX_HTML);
  });
});

test("propagates an aborted request instead of treating it as a denial", async () => {
  await withHarness(async (harness) => {
    const resolver = new NativePluginPageAssetResolver({ runtime: harness.authority });
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(
      resolver.read({ ...request(harness.binding, PAGE_ENTRY), signal: controller.signal }),
      (error: unknown) => (error as { name?: unknown }).name === "AbortError",
    );
  });
});