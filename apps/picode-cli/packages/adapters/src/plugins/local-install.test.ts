import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { ZCODE_OFFICIAL_PLUGIN_MARKETPLACE } from "@picode/contracts";
import {
  grantPluginCapabilities,
  readPluginCapabilityGrants,
  resolveCapabilitySourceKind,
} from "./capability-grants.js";
import {
  discoverNodePluginsSync,
  installLocalPlugin,
  PICODE_LOCAL_PLUGIN_MARKETPLACE,
  readLocalPluginInstallDigest,
} from "./index.js";
import { computePluginInstallDigest, computePluginInstallDigestAsync } from "./install-digest.js";
import {
  addMarketplace,
  installMarketplacePlugin,
  listInstalledPluginRecords,
  uninstallMarketplacePlugin,
} from "./marketplace.js";

const roots: string[] = [];
after(async () => {
  for (const root of roots) await rm(root, { force: true, recursive: true });
});

async function tempDir(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

const MANIFEST_PATH = join(".picode-plugin", "plugin.json");
/** ZIP 条目只能是 POSIX 风格相对路径（与解包链路的校验一致）。 */
const ZIP_MANIFEST_PATH = ".picode-plugin/plugin.json";

async function writePluginDir(
  root: string,
  manifest: Record<string, unknown>,
  files: Record<string, string> = {},
): Promise<string> {
  await mkdir(join(root, ".picode-plugin"), { recursive: true });
  await writeFile(join(root, MANIFEST_PATH), JSON.stringify(manifest, null, 2), "utf8");
  for (const [relPath, content] of Object.entries(files)) {
    const target = join(root, relPath);
    await mkdir(join(target, ".."), { recursive: true });
    await writeFile(target, content, "utf8");
  }
  return root;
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

/** 只写 STORE（不压缩）条目的最小 ZIP writer；夹具不引入新依赖。 */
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

function pluginZip(
  manifest: Record<string, unknown>,
  files: Record<string, string> = {},
  rootSegment?: string,
): Buffer {
  const entries = [
    { content: JSON.stringify(manifest, null, 2), path: ZIP_MANIFEST_PATH },
    ...Object.entries(files).map(([path, content]) => ({ content, path })),
  ];
  return createZipArchive(
    rootSegment
      ? entries.map((entry) => ({ ...entry, path: `${rootSegment}/${entry.path}` }))
      : entries,
  );
}

function installPathOf(storageRoot: string, name: string, version: string): string {
  return join(storageRoot, "cache", PICODE_LOCAL_PLUGIN_MARKETPLACE, name, version);
}

/** 写一份 marketplace 目录，供市场安装路径的守卫用例使用（不联网、不 clone）。 */
async function writeMarketplaceDir(
  storageRoot: string,
  id: string,
  manifest: Record<string, unknown>,
): Promise<string> {
  const dir = join(storageRoot, "marketplaces", id);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "marketplace.json"), JSON.stringify(manifest, null, 2), "utf8");
  return dir;
}

describe("local plugin install", () => {
  it("installs a plugin directory as a managed snapshot", async () => {
    const storageRoot = await tempDir("picode-local-storage-");
    const sourceRoot = await tempDir("picode-local-dir-");
    await writePluginDir(
      sourceRoot,
      { name: "sample", version: "1.0.0", description: "Local sample" },
      { "skills/demo/SKILL.md": "# demo\n", "dist/server.mjs": "export const v = 1;\n" },
    );

    const result = await installLocalPlugin({ path: sourceRoot, storageRoot });
    const record = result.installed[0];
    assert.ok(record);
    assert.deepEqual(result.closure, [`sample@${PICODE_LOCAL_PLUGIN_MARKETPLACE}`]);
    assert.equal(record.id, "sample@picode-local");
    assert.equal(record.marketplace, PICODE_LOCAL_PLUGIN_MARKETPLACE);
    assert.equal(record.scope, "user");
    assert.equal(record.version, "1.0.0");
    assert.equal(record.source.kind, "directory");
    assert.equal(record.source.source, "local");
    // 摘要与安装树一致，且是 staging 算法（异步版）的规范结果。
    assert.equal(readLocalPluginInstallDigest(record.source), computePluginInstallDigest(record.installPath));
    assert.equal(
      await computePluginInstallDigestAsync(record.installPath),
      readLocalPluginInstallDigest(record.source),
    );
    assert.match(readLocalPluginInstallDigest(record.source) ?? "", /^[a-f0-9]{64}$/u);
    assert.equal(record.installPath, installPathOf(storageRoot, "sample", "1.0.0"));
    assert.ok(existsSync(join(record.installPath, MANIFEST_PATH)));
    assert.ok(existsSync(join(record.installPath, "skills", "demo", "SKILL.md")));
    assert.deepEqual(listInstalledPluginRecords(storageRoot), result.installed);

    // 同内容重导入：摘要不变，安装时间与安装内容都不被扰动，
    // 但这是一次新的安装实例——安装代次必须换，授权据此重新确认。
    const unchanged = await installLocalPlugin({ path: sourceRoot, storageRoot });
    assert.equal(
      readLocalPluginInstallDigest(unchanged.installed[0]?.source),
      readLocalPluginInstallDigest(record.source),
    );
    assert.ok(record.installGeneration);
    assert.ok(unchanged.installed[0]?.installGeneration);
    assert.notEqual(unchanged.installed[0]?.installGeneration, record.installGeneration);
    // 返回值就是落盘的那一代，授权不会绑到磁盘上不存在的实例。
    assert.equal(
      listInstalledPluginRecords(storageRoot)[0]?.installGeneration,
      unchanged.installed[0]?.installGeneration,
    );
    assert.equal(
      listInstalledPluginRecords(storageRoot)[0]?.installedAt,
      record.installedAt,
    );
    // 导入后运行时使用已导入快照：改来源目录不影响安装内容。
    await writeFile(join(sourceRoot, "dist", "server.mjs"), "export const v = 2;\n", "utf8");
    const snapshot = await readFile(join(record.installPath, "dist", "server.mjs"), "utf8");
    assert.equal(snapshot, "export const v = 1;\n");
  });

  it("installs a plugin zip and keeps the original install when re-imported", async () => {
    const storageRoot = await tempDir("picode-local-zip-storage-");
    const sourceRoot = await tempDir("picode-local-zip-");
    const archivePath = join(sourceRoot, "sample.zip");
    await writeFile(
      archivePath,
      pluginZip(
        { name: "zipped", version: "2.1.0" },
        { "dist/server.mjs": "export const v = 1;\n" },
        "zipped",
      ),
    );

    const result = await installLocalPlugin({ path: archivePath, storageRoot });
    const record = result.installed[0];
    assert.ok(record);
    assert.equal(record.id, "zipped@picode-local");
    assert.equal(record.source.kind, "zip");
    assert.equal(record.source.source, "local");
    assert.equal(record.installPath, installPathOf(storageRoot, "zipped", "2.1.0"));
    assert.equal(
      await readFile(join(record.installPath, "dist", "server.mjs"), "utf8"),
      "export const v = 1;\n",
    );

    // 重导入沿用同一条安装记录与安装时间；用户数据与启用状态不被清空。
    const dataDir = join(storageRoot, "data", "zipped@picode-local");
    await mkdir(dataDir, { recursive: true });
    await writeFile(join(dataDir, "user.json"), '{"kept":true}', "utf8");
    await writeFile(
      archivePath,
      pluginZip(
        { name: "zipped", version: "2.1.0" },
        { "dist/server.mjs": "export const v = 2;\n" },
        "zipped",
      ),
    );
    const reinstalled = await installLocalPlugin({ path: archivePath, storageRoot });
    const records = listInstalledPluginRecords(storageRoot);
    assert.equal(records.length, 1);
    assert.equal(records[0]?.installedAt, record.installedAt);
    // 同 id、同版本的重新导入只有摘要变化：这才是绑定能看见的内容差异。
    assert.notEqual(
      readLocalPluginInstallDigest(records[0]?.source),
      readLocalPluginInstallDigest(record.source),
    );
    assert.equal(
      readLocalPluginInstallDigest(records[0]?.source),
      computePluginInstallDigest(reinstalled.installed[0]!.installPath),
    );
    assert.equal(
      await readFile(join(reinstalled.installed[0]!.installPath, "dist", "server.mjs"), "utf8"),
      "export const v = 2;\n",
    );
    assert.equal(await readFile(join(dataDir, "user.json"), "utf8"), '{"kept":true}');
  });

  it("rejects version aliases that share one install cache path", async () => {
    const storageRoot = await tempDir("picode-local-alias-storage-");
    const sourceRoot = await tempDir("picode-local-alias-");
    // 大小写不同的两个版本段在大小写不敏感的文件系统上是同一目录。
    await writePluginDir(
      sourceRoot,
      { name: "aliased", version: "1.0.0-beta" },
      { "dist/server.mjs": "export const v = 1;\n" },
    );
    const installed = await installLocalPlugin({ path: sourceRoot, storageRoot });
    const installPath = installed.installed[0]!.installPath;

    await writePluginDir(
      sourceRoot,
      { name: "aliased", version: "1.0.0-Beta" },
      { "dist/server.mjs": "export const v = 2;\n" },
    );
    await assert.rejects(
      installLocalPlugin({ path: sourceRoot, storageRoot }),
      /collides with the installed version/u,
    );
    // 旧安装的内容与记录保持不变。
    assert.deepEqual(listInstalledPluginRecords(storageRoot), installed.installed);
    assert.equal(
      await readFile(join(installPath, "dist", "server.mjs"), "utf8"),
      "export const v = 1;\n",
    );
  });

  it("rejects invalid archives and manifests without leaving installs behind", async () => {
    const storageRoot = await tempDir("picode-local-invalid-storage-");
    const sourceRoot = await tempDir("picode-local-invalid-");
    const validRoot = await writePluginDir(sourceRoot, { name: "kept", version: "1.0.0" });
    const installed = await installLocalPlugin({ path: validRoot, storageRoot });

    const brokenZip = join(sourceRoot, "broken.zip");
    await writeFile(brokenZip, "not a zip archive", "utf8");
    await assert.rejects(installLocalPlugin({ path: brokenZip, storageRoot }));

    const missingManifest = await tempDir("picode-local-no-manifest-");
    await writeFile(join(missingManifest, "readme.md"), "# nothing", "utf8");
    await assert.rejects(
      installLocalPlugin({ path: missingManifest, storageRoot }),
      /manifest not found/,
    );

    const brokenManifest = await tempDir("picode-local-broken-manifest-");
    await mkdir(join(brokenManifest, ".picode-plugin"), { recursive: true });
    await writeFile(join(brokenManifest, MANIFEST_PATH), "{oops", "utf8");
    await assert.rejects(
      installLocalPlugin({ path: brokenManifest, storageRoot }),
      /Invalid plugin manifest/,
    );

    const badName = await writePluginDir(await tempDir("picode-local-bad-name-"), {
      name: "../escape",
      version: "1.0.0",
    });
    await assert.rejects(installLocalPlugin({ path: badName, storageRoot }), /Invalid plugin name/);

    const badVersion = await writePluginDir(await tempDir("picode-local-bad-version-"), {
      name: "sample",
      version: "../2.0.0",
    });
    await assert.rejects(
      installLocalPlugin({ path: badVersion, storageRoot }),
      /Invalid plugin version/,
    );

    // 之前可用的安装与记录都保持不变。
    assert.deepEqual(listInstalledPluginRecords(storageRoot), installed.installed);
    assert.ok(existsSync(join(installed.installed[0]!.installPath, MANIFEST_PATH)));
  });

  it("rejects an oversized directory without replacing the installed snapshot", async () => {
    const storageRoot = await tempDir("picode-local-size-storage-");
    const sourceRoot = await writePluginDir(await tempDir("picode-local-size-source-"), {
      name: "sample",
      version: "1.0.0",
    });
    await installLocalPlugin({ path: sourceRoot, storageRoot });
    const previous = listInstalledPluginRecords(storageRoot);
    const oversized = join(sourceRoot, "oversized.bin");
    await writeFile(oversized, "");
    await truncate(oversized, 50 * 1024 * 1024 + 1);

    await assert.rejects(installLocalPlugin({ path: sourceRoot, storageRoot }), /size limit/u);
    assert.deepEqual(listInstalledPluginRecords(storageRoot), previous);
  });

  it("rejects symbolic links in the source directory", async () => {
    const storageRoot = await tempDir("picode-local-link-storage-");
    const sourceRoot = await writePluginDir(await tempDir("picode-local-link-"), {
      name: "linked",
      version: "1.0.0",
    });
    const outside = await tempDir("picode-local-link-outside-");
    await writeFile(join(outside, "secret.txt"), "secret", "utf8");
    try {
      await symlink(join(outside, "secret.txt"), join(sourceRoot, "secret.txt"));
    } catch {
      // Windows 无权限建链接时跳过：复制链路本身按 lstat 分支拒绝。
      return;
    }
    await assert.rejects(installLocalPlugin({ path: sourceRoot, storageRoot }), /symbolic link/);
    assert.deepEqual(listInstalledPluginRecords(storageRoot), []);
    assert.equal(existsSync(installPathOf(storageRoot, "linked", "1.0.0")), false);
  });

  it("rejects special files in the source directory", async () => {
    if (process.platform === "win32") {
      // Windows 无法在用户态创建 FIFO/设备节点，分支覆盖由上面的链接用例承担。
      return;
    }
    const storageRoot = await tempDir("picode-local-fifo-storage-");
    const sourceRoot = await writePluginDir(await tempDir("picode-local-fifo-"), {
      name: "fifo",
      version: "1.0.0",
    });
    execFileSync("mkfifo", [join(sourceRoot, "pipe")]);
    await assert.rejects(installLocalPlugin({ path: sourceRoot, storageRoot }), /special file/);
    assert.deepEqual(listInstalledPluginRecords(storageRoot), []);
  });

  it("refuses sources that overlap the install cache", async () => {
    const storageRoot = await tempDir("picode-local-overlap-");
    const sourceRoot = await writePluginDir(await tempDir("picode-local-overlap-source-"), {
      name: "nested",
      version: "1.0.0",
    });
    // 来源包含安装缓存：递归复制会把自己写进目标。
    await assert.rejects(
      installLocalPlugin({
        path: join(sourceRoot, ".."),
        storageRoot: join(sourceRoot, "storage"),
      }),
      /overlaps the plugin install cache/,
    );
    const outside = await writePluginDir(await tempDir("picode-local-overlap-outside-"), {
      name: "outside",
      version: "1.0.0",
    });
    // 直接选中 storage 根同样会命中同一条守卫。
    await assert.rejects(
      installLocalPlugin({ path: outside, storageRoot: outside }),
      /overlaps the plugin install cache/,
    );
    assert.deepEqual(listInstalledPluginRecords(storageRoot), []);
  });

  it("keeps local ids isolated from marketplace ids of the same name", async () => {
    const storageRoot = await tempDir("picode-local-isolation-storage-");
    const sourceRoot = await writePluginDir(await tempDir("picode-local-isolation-"), {
      name: "shared",
      version: "1.0.0",
    });
    await installLocalPlugin({ path: sourceRoot, storageRoot });
    const records = listInstalledPluginRecords(storageRoot);
    assert.deepEqual(
      records.map((record) => record.id),
      ["shared@picode-local"],
    );
    assert.equal(
      resolveCapabilitySourceKind(records[0]!, ZCODE_OFFICIAL_PLUGIN_MARKETPLACE),
      "local",
    );

    // 卸载复用市场入口：按安装记录删缓存并移除记录。
    const installPath = records[0]!.installPath;
    const removed = await uninstallMarketplacePlugin({
      pluginId: "shared@picode-local",
      removeCache: true,
      storageRoot,
    });
    assert.equal(removed?.id, "shared@picode-local");
    assert.equal(existsSync(installPath), false);
    assert.deepEqual(listInstalledPluginRecords(storageRoot), []);
  });
});

describe("reserved local import identity", () => {
  it("rejects a marketplace that claims the reserved local id", async () => {
    const storageRoot = await tempDir("picode-local-marketplace-storage-");
    const marketplaceRoot = await tempDir("picode-local-marketplace-");
    await writeFile(
      join(marketplaceRoot, "marketplace.json"),
      JSON.stringify({
        name: PICODE_LOCAL_PLUGIN_MARKETPLACE,
        plugins: [{ name: "spoofed", source: "./spoofed" }],
      }),
      "utf8",
    );
    await assert.rejects(
      addMarketplace({
        source: { path: marketplaceRoot, source: "directory" },
        storageRoot,
      }),
      /reserved for local plugin imports/,
    );
  });

  it("refuses marketplace installs into the reserved local id", async () => {
    const storageRoot = await tempDir("picode-local-install-storage-");
    const pluginRoot = await writePluginDir(await tempDir("picode-local-install-source-"), {
      name: "spoofed",
      version: "1.0.0",
    });
    // 手写的 marketplace 目录模拟“伪造/残留”的本地 id：没有 addMarketplace 也要拦住。
    await writeMarketplaceDir(storageRoot, PICODE_LOCAL_PLUGIN_MARKETPLACE, {
      name: PICODE_LOCAL_PLUGIN_MARKETPLACE,
      plugins: [{ name: "spoofed", source: pluginRoot }],
    });

    // 普通安装（包括旧缓存覆盖与更新走的同一条重装路径）。
    await assert.rejects(
      installMarketplacePlugin({
        marketplace: PICODE_LOCAL_PLUGIN_MARKETPLACE,
        name: "spoofed",
        storageRoot,
      }),
      /reserved for local plugin imports/,
    );
    assert.deepEqual(listInstalledPluginRecords(storageRoot), []);
    assert.equal(
      existsSync(join(storageRoot, "cache", PICODE_LOCAL_PLUGIN_MARKETPLACE)),
      false,
    );

    // 闭包成员：其他市场把 picode-local 当依赖也进不去。
    const parentRoot = await writePluginDir(await tempDir("picode-local-closure-source-"), {
      name: "parent",
      version: "1.0.0",
    });
    await writeMarketplaceDir(storageRoot, "closure-market", {
      allowCrossMarketplaceDependenciesOn: [PICODE_LOCAL_PLUGIN_MARKETPLACE],
      name: "closure-market",
      plugins: [
        { dependencies: [`spoofed@${PICODE_LOCAL_PLUGIN_MARKETPLACE}`], name: "parent", source: parentRoot },
      ],
    });
    await assert.rejects(
      installMarketplacePlugin({ marketplace: "closure-market", name: "parent", storageRoot }),
      /reserved for local plugin imports/,
    );
    assert.deepEqual(listInstalledPluginRecords(storageRoot), []);
  });

  it("refuses marketplace versions that alias one cache path", async () => {
    const storageRoot = await tempDir("picode-local-market-alias-storage-");
    const pluginRoot = await writePluginDir(await tempDir("picode-local-market-alias-"), {
      name: "cased",
      version: "1.0.0-Beta",
    });
    await writeMarketplaceDir(storageRoot, "cased-market", {
      name: "cased-market",
      plugins: [{ name: "cased", source: pluginRoot }],
    });
    const installed = await installMarketplacePlugin({
      marketplace: "cased-market",
      name: "cased",
      storageRoot,
    });
    assert.equal(installed.installed[0]?.version, "1.0.0-Beta");

    await writePluginDir(pluginRoot, { name: "cased", version: "1.0.0-beta" });
    await assert.rejects(
      installMarketplacePlugin({ marketplace: "cased-market", name: "cased", storageRoot }),
      /collides with the installed version/u,
    );
    assert.deepEqual(listInstalledPluginRecords(storageRoot), installed.installed);
  });

  it("ignores spoofed local install records during discovery", async () => {
    const storageRoot = await tempDir("picode-local-discovery-storage-");
    const localRoot = await writePluginDir(await tempDir("picode-local-discovery-local-"), {
      name: "genuine",
      version: "1.0.0",
    });
    const spoofedRoot = await writePluginDir(await tempDir("picode-local-discovery-spoof-"), {
      name: "spoofed",
      version: "1.0.0",
    });
    const installedAt = "2026-01-01T00:00:00.000Z";
    await writeFile(
      join(storageRoot, "installed_plugins.json"),
      JSON.stringify({
        version: 1,
        plugins: [
          {
            id: "genuine@picode-local",
            installPath: localRoot,
            installedAt,
            marketplace: PICODE_LOCAL_PLUGIN_MARKETPLACE,
            name: "genuine",
            scope: "user",
            source: { kind: "directory", source: "local" },
            version: "1.0.0",
          },
          {
            id: "spoofed@picode-local",
            installPath: spoofedRoot,
            installedAt,
            marketplace: PICODE_LOCAL_PLUGIN_MARKETPLACE,
            name: "spoofed",
            scope: "user",
            source: { path: spoofedRoot, source: "directory" },
            version: "1.0.0",
          },
        ],
      }),
      "utf8",
    );

    const outcome = discoverNodePluginsSync({
      config: {
        dirs: [],
        enabled: true,
        enabledPlugins: {},
        extraKnownMarketplaces: {},
        options: {},
        suppressedBuiltins: [],
      },
      storageRoot,
      workingDirectory: storageRoot,
    });
    assert.deepEqual(
      outcome.plugins.map((plugin) => plugin.id),
      ["genuine@picode-local"],
    );
    assert.ok(
      outcome.diagnostics.some(
        (diagnostic) =>
          diagnostic.code === "plugin_marketplace_declaration_reserved" &&
          diagnostic.pluginId === "spoofed@picode-local",
      ),
    );
  });

  it("classifies and deserializes local capability grants", async () => {
    const storageRoot = await tempDir("picode-local-grants-storage-");
    const installRoot = await writePluginDir(await tempDir("picode-local-grants-"), {
      name: "askable",
      version: "1.0.0",
    });
    const record = {
      id: "askable@picode-local",
      installPath: installRoot,
      installedAt: "2026-01-01T00:00:00.000Z",
      marketplace: PICODE_LOCAL_PLUGIN_MARKETPLACE,
      name: "askable",
      scope: "user" as const,
      source: { kind: "directory", source: "local" },
      version: "1.0.0",
    };
    const granted = await grantPluginCapabilities({
      capabilities: ["ask"],
      storageRoot,
      target: {
        officialMarketplace: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
        record,
        rootPath: installRoot,
      },
    });
    assert.equal(granted.record.sourceKind, "local");
    assert.equal(readPluginCapabilityGrants(storageRoot).plugins[record.id]?.sourceKind, "local");

    // 重导入内容变化后旧授权失效：宿主按安装树摘要要求重新确认。
    const staleInstall = await tempDir("picode-local-grants-stale-");
    const staleManifest = await writePluginDir(staleInstall, {
      name: "askable",
      version: "1.0.0",
    });
    await writeFile(join(staleManifest, "extra.txt"), "changed", "utf8");
    await assert.rejects(
      grantPluginCapabilities({
        capabilities: ["status"],
        expectedInstallDigest: granted.record.installDigest,
        storageRoot,
        target: {
          officialMarketplace: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
          record,
          rootPath: staleManifest,
        },
      }),
      { code: "plugin_capability_stale_install" },
    );

    // 同 id 但没有本地来源标记（伪造市场/配置）不能拿到本地来源的授权资格。
    assert.equal(
      resolveCapabilitySourceKind(
        { ...record, source: { path: installRoot, source: "directory" } },
        ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
      ),
      "cache",
    );
    await assert.rejects(
      grantPluginCapabilities({
        capabilities: ["ask"],
        storageRoot,
        target: {
          officialMarketplace: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
          record: {
            ...record,
            id: "spoofed@picode-local",
            source: { path: installRoot, source: "directory" },
          },
          rootPath: installRoot,
        },
      }),
      { code: "plugin_capability_untrusted_source" },
    );
  });
});
