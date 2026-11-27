import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import type { Logger } from "@picode/contracts";
import { PICODE_PLUGIN_MANIFEST_PATH, ZCODE_PLUGIN_MANIFEST_PATH } from "@picode/shared";
import { resolveOfficialPluginRoots } from "./bundled-plugins.js";
import { writeOfficialPluginRuntimeManifest } from "./official-plugin-runtime.js";

async function createTempRoot(t: TestContext): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "picode-official-manifest-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function writeManifest(
  root: string,
  relativePath: string,
  contents: string,
): Promise<string> {
  const path = join(root, relativePath);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, contents);
  return path;
}

const marketplace = "zcode-plugins-official";
const name = "node-repl-host";
const version = "0.6.0";

function mockSeaSeed(t: TestContext, files: Record<string, string>): void {
  const prefix = "zcode-official-plugins/";
  const getBuiltinModule = process.getBuiltinModule;
  t.mock.method(process, "getBuiltinModule", (id: string) =>
    id === "node:sea"
      ? {
          isSea: () => true,
          getAsset: (key: string) => {
            assert.equal(key, `${prefix}manifest.json`);
            return JSON.stringify({
              version: 1,
              plugins: [
                {
                  marketplace,
                  name,
                  version,
                  files: Object.entries(files).map(([path, contents]) => ({
                    path,
                    sha256: createHash("sha256").update(contents).digest("hex"),
                  })),
                },
              ],
            });
          },
          getRawAsset: (key: string) => {
            const base = `${prefix}${marketplace}/${name}/${version}/`;
            assert.ok(key.startsWith(base));
            return Buffer.from(files[key.slice(base.length)]);
          },
        }
      : getBuiltinModule(id),
  );
}

for (const [manifests, expectedDescription] of [
  [[PICODE_PLUGIN_MANIFEST_PATH], "canonical"],
  [[ZCODE_PLUGIN_MANIFEST_PATH], "legacy"],
  // 双清单输入将旧清单排在首位，验证优先级与 SEA 文件顺序无关。
  [[ZCODE_PLUGIN_MANIFEST_PATH, PICODE_PLUGIN_MANIFEST_PATH], "canonical"],
] as const) {
  test(`seeds an embedded official plugin with ${manifests.join(" and ")}`, async (t) => {
    const storageRoot = await createTempRoot(t);
    const files: Record<string, string> = Object.fromEntries([
      ...manifests.map((path) => [
        path,
        JSON.stringify({
          name,
          description: path === PICODE_PLUGIN_MANIFEST_PATH ? "canonical" : "legacy",
        }),
      ]),
      ["dist/mcp/server.js", "// fixture\n"],
    ]);
    mockSeaSeed(t, files);

    resolveOfficialPluginRoots({ storageRoot });

    const cacheRoot = join(storageRoot, "cache", marketplace, name, version);
    for (const path of manifests) assert.ok(existsSync(join(cacheRoot, path)));
    assert.ok(existsSync(join(cacheRoot, ".zcode-plugin-seed.json")));
    const catalog = JSON.parse(
      await readFile(join(storageRoot, "marketplaces", marketplace, "marketplace.json"), "utf8"),
    );
    assert.equal(catalog.plugins[0].description, expectedDescription);
  });
}

test("malformed canonical seed preserves the current cache and reports degradation", async (t) => {
  const storageRoot = await createTempRoot(t);
  const files = {
    [PICODE_PLUGIN_MANIFEST_PATH]: JSON.stringify({ name, mcpServers: { server: {} } }),
    [ZCODE_PLUGIN_MANIFEST_PATH]: JSON.stringify({ name }),
    "dist/mcp/server.js": "// fixture\n",
  };
  mockSeaSeed(t, files);
  const pluginCache = join(storageRoot, "cache", marketplace, name);
  const cacheRoot = join(pluginCache, version);
  const manifestPath = join(cacheRoot, PICODE_PLUGIN_MANIFEST_PATH);
  const markerPath = join(cacheRoot, ".zcode-plugin-seed.json");
  const warn = t.mock.fn<Logger["warn"]>();
  const logger: Logger = { warn, info() {}, debug() {}, error() {}, child: () => logger };

  assert.deepEqual(resolveOfficialPluginRoots({ logger, storageRoot }), []);
  const originalManifest = await readFile(manifestPath, "utf8");
  const originalMarker = await readFile(markerPath, "utf8");
  assert.equal(
    JSON.parse(originalManifest).mcpServers.server.args.at(-1),
    join(cacheRoot, "dist", "mcp", "server.js"),
  );
  assert.equal(warn.mock.callCount(), 0);

  files[PICODE_PLUGIN_MANIFEST_PATH] = "{";
  assert.deepEqual(resolveOfficialPluginRoots({ logger, storageRoot }), []);
  assert.equal(warn.mock.callCount(), 1);
  assert.equal(warn.mock.calls[0].arguments[1]?.errorCode, "ZCODE_PLUGIN_SEED_INVALID_MANIFEST");
  assert.match(String(warn.mock.calls[0].arguments[1]?.errorMessage), /invalid JSON/);
  assert.equal(await readFile(manifestPath, "utf8"), originalManifest);
  assert.equal(await readFile(markerPath, "utf8"), originalMarker);
  assert.deepEqual(await readdir(pluginCache), [version]);
});

test("invalid canonical MCP configuration falls back to an older legacy cache", async (t) => {
  const storageRoot = await createTempRoot(t);
  const pluginCache = join(storageRoot, "cache", marketplace, name);
  const legacyRoot = join(pluginCache, "0.5.0");
  await writeManifest(legacyRoot, ZCODE_PLUGIN_MANIFEST_PATH, JSON.stringify({ name }));
  await writeManifest(legacyRoot, "dist/mcp/server.js", "// fixture\n");
  mockSeaSeed(t, {
    [PICODE_PLUGIN_MANIFEST_PATH]: JSON.stringify({ name, mcpServers: { server: null } }),
    [ZCODE_PLUGIN_MANIFEST_PATH]: JSON.stringify({ name }),
    "dist/mcp/server.js": "// fixture\n",
  });
  const warn = t.mock.fn<Logger["warn"]>();
  const logger: Logger = { warn, info() {}, debug() {}, error() {}, child: () => logger };

  assert.deepEqual(resolveOfficialPluginRoots({ logger, storageRoot }), [legacyRoot]);
  assert.equal(warn.mock.callCount(), 1);
  assert.match(String(warn.mock.calls[0].arguments[1]?.errorMessage), /invalid mcpServers/);
  assert.deepEqual(await readdir(pluginCache), ["0.5.0"]);
});

test("does not seed a legacy filesystem manifest when the canonical path is not a file", async (t) => {
  const root = await createTempRoot(t);
  const sourceRoot = join(root, "packages", "node-repl-host");
  const storageRoot = join(root, "plugin-storage");
  await writeManifest(
    sourceRoot,
    ZCODE_PLUGIN_MANIFEST_PATH,
    JSON.stringify({ name, description: "legacy" }),
  );
  await writeManifest(sourceRoot, "dist/mcp/server.js", "// fixture\n");
  await mkdir(join(sourceRoot, PICODE_PLUGIN_MANIFEST_PATH), { recursive: true });
  const entrypoint = process.argv[1];
  process.argv[1] = join(root, "zcode.cjs");
  t.after(() => {
    process.argv[1] = entrypoint;
  });

  resolveOfficialPluginRoots({ storageRoot });

  assert.ok(!existsSync(join(storageRoot, "cache", marketplace, name, version)));
  const catalog = JSON.parse(
    await readFile(join(storageRoot, "marketplaces", marketplace, "marketplace.json"), "utf8"),
  );
  assert.equal(
    catalog.plugins.find((entry: { name: string }) => entry.name === name)?.description,
    undefined,
  );
});

test("rewrites only the canonical official runtime manifest when both files exist", async (t) => {
  const rootPath = await createTempRoot(t);
  const legacy = await writeManifest(rootPath, ZCODE_PLUGIN_MANIFEST_PATH, "{}");
  const canonical = await writeManifest(
    rootPath,
    PICODE_PLUGIN_MANIFEST_PATH,
    JSON.stringify({ name, mcpServers: { server: {} } }),
  );

  writeOfficialPluginRuntimeManifest({ pluginName: name, rootPath });

  assert.equal(
    JSON.parse(await readFile(canonical, "utf8")).mcpServers.server.command,
    process.execPath,
  );
  assert.equal(await readFile(legacy, "utf8"), "{}");

  await writeFile(canonical, "{");
  assert.throws(() => writeOfficialPluginRuntimeManifest({ pluginName: name, rootPath }), {
    code: "ZCODE_PLUGIN_SEED_INVALID_MANIFEST",
  });
});

test("reuses an already usable cache immediately on lock contention without blocking 15s", async (t) => {
  const storageRoot = await createTempRoot(t);
  const files: Record<string, string> = {
    [PICODE_PLUGIN_MANIFEST_PATH]: JSON.stringify({ name, description: "v1" }),
    "dist/mcp/server.js": "// v1\n",
  };
  mockSeaSeed(t, files);
  assert.deepEqual(resolveOfficialPluginRoots({ storageRoot }), []);

  // 模拟另一进程持有锁且缓存待刷新（hash 变化），但本地已有完整可用旧缓存。
  files[PICODE_PLUGIN_MANIFEST_PATH] = JSON.stringify({ name, description: "v2" });
  const cacheRoot = join(storageRoot, "cache", marketplace, name, version);
  const lockRoot = `${cacheRoot}.seed-lock`;
  await mkdir(lockRoot, { recursive: true });
  await writeFile(join(lockRoot, "owner.json"), JSON.stringify({ pid: process.pid }));

  const warn = t.mock.fn<Logger["warn"]>();
  const logger: Logger = { warn, info() {}, debug() {}, error() {}, child: () => logger };
  const startedAt = Date.now();
  assert.deepEqual(resolveOfficialPluginRoots({ logger, storageRoot }), []);
  const elapsedMs = Date.now() - startedAt;
  assert.ok(elapsedMs < 2_000, `expected fast degradation under lock contention, got ${elapsedMs}ms`);
  assert.equal(warn.mock.callCount(), 1);
  assert.equal(warn.mock.calls[0].arguments[1]?.errorCode, "ZCODE_PLUGIN_SEED_LOCK_TIMEOUT");

  // 冷却期内同摘要再次调用直接跳过争用锁，既不阻塞也不重复刷警告。
  assert.deepEqual(resolveOfficialPluginRoots({ logger, storageRoot }), []);
  assert.equal(warn.mock.callCount(), 1);
});

test("skips acquiring the seed lock when current cache and runtime manifest already match", async (t) => {
  const storageRoot = await createTempRoot(t);
  mockSeaSeed(t, {
    [PICODE_PLUGIN_MANIFEST_PATH]: JSON.stringify({ name, mcpServers: { server: {} } }),
    "dist/mcp/server.js": "// fixture\n",
  });
  assert.deepEqual(resolveOfficialPluginRoots({ storageRoot }), []);

  // 故意放置一个活跃的锁目录：既然缓存摘要与 runtime 清单已一致，快路径不应被锁阻塞或告警。
  const lockRoot = `${join(storageRoot, "cache", marketplace, name, version)}.seed-lock`;
  await mkdir(lockRoot, { recursive: true });
  await writeFile(join(lockRoot, "owner.json"), JSON.stringify({ pid: process.pid }));
  const warn = t.mock.fn<Logger["warn"]>();
  const logger: Logger = { warn, info() {}, debug() {}, error() {}, child: () => logger };

  assert.deepEqual(resolveOfficialPluginRoots({ logger, storageRoot }), []);
  assert.equal(warn.mock.callCount(), 0);
});
