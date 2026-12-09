import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, describe, it } from "node:test";
import {
  addMarketplace,
  describeMarketplacePlugin,
  getPluginDataDir,
  installMarketplacePlugin,
  listInstalledPluginRecords,
  loadKnownMarketplacesSync,
  loadMarketplaceManifestSync,
  uninstallMarketplacePlugin,
  updateMarketplace,
} from "./marketplace.js";

/**
 * Host 市场回归：只在进程内用 loopback HTTP 目录 + 固定 ZIP 产物驱动既有的
 * add/list/install/update/uninstall，验证 ZCode 兼容产物（MCP Apps 包）的安装链。
 * 夹具只有静态字节：不发外部网络请求，也不执行包内 server.mjs。
 */

const SERVER_HOST = "127.0.0.1";
const MARKETPLACE_ID = "picode-ui-plugin-fixture";
const OFFICIAL_MARKETPLACE_ID = "zcode-plugins-official";
const PLUGIN_NAME = "canvas-board";
const BROKEN_PLUGIN_NAME = "canvas-board-broken";
const PACKAGE_ROOT = "canvas-board";
const VERSION_ONE = "1.0.0";
const VERSION_TWO = "2.0.0";
const ZERO_SHA256 = "0".repeat(64);
const USER_DATA = '{"strokes":3}';
const SURFACE = {
  availability: "session",
  id: "editor",
  resourceUri: "ui://canvas-board/editor.html",
  server: "app",
} as const;
// loopback 请求不应走用户代理：清空 adapter 实际读取的代理键，测试结束后原样恢复。
const PROXY_ENV_KEYS = ["ZCODE_HTTP_PROXY", "ZCODE_NO_PROXY", "ZCODE_TOOL_ENV_PASSTHROUGH_JSON"];

interface HostMarketplaceFixture {
  close: () => Promise<void>;
  manifestUrl: string;
  officialManifestUrl: string;
  setPluginVersion: (version: string) => void;
}

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function cacheDir(storageRoot: string, version: string): string {
  return join(storageRoot, "cache", MARKETPLACE_ID, PLUGIN_NAME, version);
}

const ZIP_LOCAL_HEADER_SIGNATURE = 0x04034b50;
const ZIP_CENTRAL_HEADER_SIGNATURE = 0x02014b50;
const ZIP_END_SIGNATURE = 0x06054b50;
const ZIP_VERSION = 20;
const ZIP_STORED = 0;
const ZIP_DOS_DATE_1980_01_01 = 33;
const ZIP_UNIX_FILE_MODE = 0o100644;

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

type ZipField = [value: number, offset: number, width: 16 | 32];

function writeZipFields(buffer: Buffer, fields: readonly ZipField[]): Buffer {
  for (const [value, offset, width] of fields) {
    if (width === 16) buffer.writeUInt16LE(value, offset);
    else buffer.writeUInt32LE(value, offset);
  }
  return buffer;
}

/** 只写 STORE（不压缩）条目的最小 ZIP writer；避免为夹具引入新依赖。 */
function createZipArchive(entries: ReadonlyArray<{ path: string; content: string }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let localOffset = 0;

  for (const entry of entries) {
    const name = Buffer.from(entry.path, "utf8");
    const data = Buffer.from(entry.content, "utf8");
    const checksum = crc32(data);
    const size = data.byteLength;

    const local = writeZipFields(Buffer.alloc(30), [
      [ZIP_LOCAL_HEADER_SIGNATURE, 0, 32],
      [ZIP_VERSION, 4, 16],
      [ZIP_STORED, 8, 16],
      [ZIP_DOS_DATE_1980_01_01, 12, 16],
      [checksum, 14, 32],
      [size, 18, 32],
      [size, 22, 32],
      [name.byteLength, 26, 16],
    ]);
    const central = writeZipFields(Buffer.alloc(46), [
      [ZIP_CENTRAL_HEADER_SIGNATURE, 0, 32],
      [ZIP_VERSION, 4, 16],
      [ZIP_VERSION, 6, 16],
      [ZIP_DOS_DATE_1980_01_01, 14, 16],
      [checksum, 16, 32],
      [size, 20, 32],
      [size, 24, 32],
      [name.byteLength, 28, 16],
      [(ZIP_UNIX_FILE_MODE << 16) >>> 0, 38, 32],
      [localOffset, 42, 32],
    ]);

    localParts.push(local, name, data);
    centralParts.push(central, name);
    localOffset += local.byteLength + name.byteLength + size;
  }

  const centralDirectory = Buffer.concat(centralParts);
  const end = writeZipFields(Buffer.alloc(22), [
    [ZIP_END_SIGNATURE, 0, 32],
    [entries.length, 8, 16],
    [entries.length, 10, 16],
    [centralDirectory.byteLength, 12, 32],
    [localOffset, 16, 32],
  ]);

  return Buffer.concat([...localParts, centralDirectory, end]);
}

/** 固定版本的“已构建”产物：manifest + 服务端 JS + 页面资源，字节内容随版本变化。 */
function createPluginZip(version: string, surfaceTitle: string): Buffer {
  const manifest = {
    author: { name: "PiCode Fixture", url: "https://example.invalid/fixture" },
    description: "Deterministic MCP Apps package fixture",
    mcpServers: { app: { args: ["dist/server.mjs"], command: "node", type: "stdio" } },
    name: PLUGIN_NAME,
    ui: { surfaces: [{ ...SURFACE, title: surfaceTitle }] },
    version,
  };
  const files: Record<string, string> = {
    [version === VERSION_ONE ? ".zcode-plugin/plugin.json" : ".picode-plugin/plugin.json"]:
      JSON.stringify(manifest, null, 2),
    "dist/server.mjs": `export const fixtureVersion = "${version}";\n`,
    "ui/index.html": `<title>Canvas ${surfaceTitle} ${version}</title>\n`,
  };
  return createZipArchive(
    Object.entries(files).map(([path, content]) => ({ content, path: `${PACKAGE_ROOT}/${path}` })),
  );
}

function createMarketplaceManifest(input: {
  baseUrl: string;
  pluginVersion: string;
  zipSha256: string;
}): Record<string, unknown> {
  const zipName = `${PLUGIN_NAME}-${input.pluginVersion}.zip`;
  const zipSource = (sha256Value: string) => ({
    sha256: sha256Value,
    source: "url",
    type: "zip",
    url: `${input.baseUrl}/zips/${zipName}`,
  });
  return {
    description: "Deterministic UI_PLUGIN fixture marketplace",
    name: MARKETPLACE_ID,
    plugins: [
      {
        description: "MCP Apps canvas panel",
        name: PLUGIN_NAME,
        source: zipSource(input.zipSha256),
        version: input.pluginVersion,
      },
      {
        description: "Entry whose declared digest never matches the downloaded bytes",
        name: BROKEN_PLUGIN_NAME,
        source: zipSource(ZERO_SHA256),
        version: input.pluginVersion,
      },
    ],
  };
}

function sendJson(response: http.ServerResponse, value: unknown): void {
  response.writeHead(200, { "content-type": "application/json" });
  response.end(JSON.stringify(value));
}

async function startFixtureServer(): Promise<HostMarketplaceFixture> {
  const zips = new Map<string, Buffer>([
    [`${PLUGIN_NAME}-${VERSION_ONE}.zip`, createPluginZip(VERSION_ONE, "Skeleton")],
    [`${PLUGIN_NAME}-${VERSION_TWO}.zip`, createPluginZip(VERSION_TWO, "Freehand")],
  ]);
  let baseUrl = "";
  let pluginVersion = VERSION_ONE;

  const server = http.createServer((request, response) => {
    const path = request.url ?? "";
    if (path === "/marketplace.json") {
      const zip = zips.get(`${PLUGIN_NAME}-${pluginVersion}.zip`);
      sendJson(
        response,
        createMarketplaceManifest({
          baseUrl,
          pluginVersion,
          zipSha256: sha256(zip ?? Buffer.alloc(0)),
        }),
      );
      return;
    }
    if (path === "/official-marketplace.json") {
      sendJson(response, {
        name: OFFICIAL_MARKETPLACE_ID,
        plugins: [{ name: "impostor", version: VERSION_ONE }],
      });
      return;
    }
    const zip = zips.get(path.replace(/^\/zips\//u, ""));
    if (zip) {
      response.writeHead(200, { "content-type": "application/zip" });
      response.end(zip);
      return;
    }
    response.writeHead(404, { "content-type": "text/plain" });
    response.end("not found");
  });

  await new Promise<void>((resolvePromise) => {
    server.listen(0, SERVER_HOST, resolvePromise);
  });
  const address = server.address();
  assert.ok(address && typeof address === "object", "fixture server must expose a TCP address");
  baseUrl = `http://${SERVER_HOST}:${address.port}`;

  return {
    close: async () => {
      await new Promise<void>((resolvePromise, rejectPromise) => {
        server.close((error) => (error ? rejectPromise(error) : resolvePromise()));
        server.closeAllConnections();
      });
    },
    manifestUrl: `${baseUrl}/marketplace.json`,
    officialManifestUrl: `${baseUrl}/official-marketplace.json`,
    setPluginVersion: (next: string) => {
      pluginVersion = next;
    },
  };
}

describe("Host marketplace lifecycle for built UI plugin packages", () => {
  const envSnapshot = new Map<string, string | undefined>();
  let fixture: HostMarketplaceFixture, storageRoot: string;

  before(async () => {
    for (const key of PROXY_ENV_KEYS) {
      envSnapshot.set(key, process.env[key]);
      delete process.env[key];
    }
    storageRoot = await mkdtemp(join(tmpdir(), "zcode-plugin-marketplace-ui-"));
    fixture = await startFixtureServer();
  });

  after(async () => {
    await fixture?.close();
    await rm(storageRoot, { force: true, recursive: true });
    for (const [key, value] of envSnapshot) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("registers a personal loopback HTTP directory without installing anything", async () => {
    const record = await addMarketplace({
      source: { source: "url", url: fixture.manifestUrl },
      storageRoot,
    });
    assert.equal(record.id, MARKETPLACE_ID);
    assert.deepEqual(record.source, { source: "url", url: fixture.manifestUrl });
    assert.equal(record.pluginCount, 2);
    assert.deepEqual(listInstalledPluginRecords(storageRoot), []);

    const manifest = loadMarketplaceManifestSync(storageRoot, MARKETPLACE_ID);
    assert.deepEqual(
      manifest?.plugins.map((p) => p.name),
      [PLUGIN_NAME, BROKEN_PLUGIN_NAME],
    );
    assert.ok(loadKnownMarketplacesSync(storageRoot).some((item) => item.id === MARKETPLACE_ID));
  });

  it("rejects a personal source that declares the reserved official id", async () => {
    await assert.rejects(
      addMarketplace({
        source: { source: "url", url: fixture.officialManifestUrl },
        storageRoot,
      }),
      { message: `Cannot add a marketplace named "${OFFICIAL_MARKETPLACE_ID}": that id is reserved for an official marketplace.` },
    );
    // 被拒绝的目录不得落成保留 id 的 known record 或 manifest。
    assert.equal(
      loadKnownMarketplacesSync(storageRoot).some((item) => item.id === OFFICIAL_MARKETPLACE_ID),
      false,
    );
    assert.equal(loadMarketplaceManifestSync(storageRoot, OFFICIAL_MARKETPLACE_ID), null);
  });

  it("does not activate a package whose zip digest differs from the manifest", async () => {
    await assert.rejects(
      installMarketplacePlugin({
        marketplace: MARKETPLACE_ID,
        name: BROKEN_PLUGIN_NAME,
        storageRoot,
      }),
      /Plugin zip sha256 mismatch/u,
    );
    assert.deepEqual(listInstalledPluginRecords(storageRoot), []);
    assert.equal(existsSync(join(storageRoot, "cache", MARKETPLACE_ID, BROKEN_PLUGIN_NAME)), false);
  });

  it("installs the built MCP Apps package and lists its declared surface", async () => {
    const result = await installMarketplacePlugin({
      marketplace: MARKETPLACE_ID,
      name: PLUGIN_NAME,
      storageRoot,
    });
    assert.deepEqual(result.closure, [`${PLUGIN_NAME}@${MARKETPLACE_ID}`]);

    const records = listInstalledPluginRecords(storageRoot);
    assert.equal(records.length, 1);
    const installed = records[0]!;
    assert.equal(installed.version, VERSION_ONE);
    assert.match(installed.commandOrigin ?? "", /^[a-f0-9]{64}$/u);
    assert.equal(installed.installPath, cacheDir(storageRoot, VERSION_ONE));
    // 市场安装与本地导入共用安装记录写入：每次真实写入都带一个持久安装代次。
    assert.match(installed.installGeneration ?? "", /^[0-9a-f-]{36}$/u);
    assert.equal(result.installed[0]?.installGeneration, installed.installGeneration);

    const described = await describeMarketplacePlugin({
      marketplace: MARKETPLACE_ID,
      name: PLUGIN_NAME,
      storageRoot,
    });
    assert.deepEqual(described.diagnostics, []);
    assert.equal(described.metadata?.version, VERSION_ONE);
    assert.equal(described.metadata?.author, "PiCode Fixture");
    assert.deepEqual(described.components.find((group) => group.kind === "mcp")?.items, [
      { name: "app" },
    ]);
  });

  it("refreshes to the second version and keeps install identity and plugin data", async () => {
    const pluginId = `${PLUGIN_NAME}@${MARKETPLACE_ID}`;
    const [installedBefore] = listInstalledPluginRecords(storageRoot);
    assert.ok(installedBefore);
    const dataDir = getPluginDataDir(storageRoot, pluginId);
    await mkdir(dataDir, { recursive: true });
    await writeFile(join(dataDir, "canvas.json"), USER_DATA, "utf8");

    fixture.setPluginVersion(VERSION_TWO);
    const [refreshed] = await updateMarketplace({ marketplace: MARKETPLACE_ID, storageRoot });
    assert.equal(refreshed?.id, MARKETPLACE_ID);
    const [refreshedPlugin] =
      loadMarketplaceManifestSync(storageRoot, MARKETPLACE_ID)?.plugins ?? [];
    assert.equal(refreshedPlugin?.version, VERSION_TWO);

    await installMarketplacePlugin({ marketplace: MARKETPLACE_ID, name: PLUGIN_NAME, storageRoot });
    const records = listInstalledPluginRecords(storageRoot);
    assert.equal(records.length, 1);
    const installedAfter = records[0]!;
    assert.equal(installedAfter.version, VERSION_TWO);
    assert.equal(installedAfter.installPath, cacheDir(storageRoot, VERSION_TWO));
    assert.ok(existsSync(join(installedAfter.installPath, ".picode-plugin", "plugin.json")));
    // 更新复用同一条安装记录：安装时间与 scope 不被刷新覆盖。
    assert.equal(installedAfter.installedAt, installedBefore.installedAt);
    assert.equal(installedAfter.scope, installedBefore.scope);
    // 但这是一次新的安装实例：旧批准要重新确认，不能复用上一个代次。
    assert.ok(installedBefore.installGeneration);
    assert.notEqual(installedAfter.installGeneration, installedBefore.installGeneration);
    assert.equal(installedAfter.commandOrigin, installedBefore.commandOrigin);
    assert.equal(await readFile(join(dataDir, "canvas.json"), "utf8"), USER_DATA);
    const pageHtml = await readFile(join(installedAfter.installPath, "ui", "index.html"), "utf8");
    assert.match(pageHtml, new RegExp(VERSION_TWO.replaceAll(".", "\\."), "u"));
  });

  it("keeps the installation retriable when Windows locks a plugin data file", { skip: process.platform !== "win32" }, async () => {
    const lockStorage = join(storageRoot, "locked-uninstall");
    await addMarketplace({ source: { source: "url", url: fixture.manifestUrl }, storageRoot: lockStorage });
    await installMarketplacePlugin({ marketplace: MARKETPLACE_ID, name: PLUGIN_NAME, storageRoot: lockStorage });
    const [installed] = listInstalledPluginRecords(lockStorage);
    assert.ok(installed);
    const dataDir = getPluginDataDir(lockStorage, installed.id);
    await mkdir(dataDir, { recursive: true });
    const db = new DatabaseSync(join(dataDir, "documents.sqlite"));
    const uninstall = () => uninstallMarketplacePlugin({
      pluginId: installed.id,
      removeCache: true,
      storageRoot: lockStorage,
    });
    try {
      db.exec("CREATE TABLE documents (id TEXT PRIMARY KEY)");
      await assert.rejects(uninstall(), { code: /^(EBUSY|EPERM)$/u });
      assert.deepEqual(listInstalledPluginRecords(lockStorage), [installed]);
      assert.ok(existsSync(join(installed.installPath, ".picode-plugin", "plugin.json")));
    } finally {
      db.close();
    }
    assert.equal((await uninstall())?.id, installed.id);
    assert.deepEqual(listInstalledPluginRecords(lockStorage), []);
    assert.equal(existsSync(dataDir), false);
  });

  it("uninstalls the package while keeping plugin data on request", async () => {
    const pluginId = `${PLUGIN_NAME}@${MARKETPLACE_ID}`;
    const removed = await uninstallMarketplacePlugin({
      keepData: true,
      pluginId,
      removeCache: true,
      storageRoot,
    });
    assert.ok(removed);
    assert.equal(removed.id, pluginId);
    assert.deepEqual(listInstalledPluginRecords(storageRoot), []);
    assert.equal(existsSync(removed.installPath), false);
    assert.equal(existsSync(getPluginDataDir(storageRoot, pluginId)), true);
    assert.equal(await uninstallMarketplacePlugin({ pluginId, storageRoot }), null);
  });
});
