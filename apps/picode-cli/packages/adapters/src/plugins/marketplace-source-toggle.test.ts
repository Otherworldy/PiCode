import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { withPluginStorageLock } from "./plugin-storage-lock.js";
import {
  addMarketplace,
  describeMarketplacePlugin,
  ensureMarketplaceManifestAvailable,
  installMarketplacePlugin,
  isMarketplaceSourceEnabled,
  listDisabledMarketplaceIdsSync,
  listInstalledPluginRecords,
  MarketplaceSourceDisabledError,
  previewMarketplacePluginInstall,
  setMarketplaceSourceEnabled,
  updateMarketplace,
  validateMarketplacePlugin,
  validateMarketplaceSource,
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

async function writePluginDir(root: string, files: Record<string, string> = {}): Promise<string> {
  await mkdir(join(root, "skills", "demo"), { recursive: true });
  await writeFile(join(root, "skills", "demo", "SKILL.md"), "# demo\n", "utf8");
  for (const [relPath, content] of Object.entries(files)) {
    const target = join(root, relPath);
    await mkdir(join(target, ".."), { recursive: true });
    await writeFile(target, content, "utf8");
  }
  return root;
}

async function writeMarketplaceSource(
  id: string,
  plugins: Array<Record<string, unknown>>,
  extra: Record<string, unknown> = {},
): Promise<string> {
  const root = await tempDir(`picode-toggle-mkt-${id}-`);
  await writeFile(
    join(root, "marketplace.json"),
    JSON.stringify({ name: id, plugins, ...extra }, null, 2),
    "utf8",
  );
  return root;
}

async function registerMarketplace(storageRoot: string, sourcePath: string): Promise<string> {
  const record = await addMarketplace({
    source: { path: sourcePath, source: "directory" },
    storageRoot,
  });
  return record.id;
}

async function disableSource(storageRoot: string, marketplace: string): Promise<void> {
  await withPluginStorageLock(storageRoot, () =>
    setMarketplaceSourceEnabled({ enabled: false, marketplace, storageRoot }),
  );
}

describe("marketplace source enablement state", () => {
  it("treats a missing state file as fully enabled", async () => {
    const storageRoot = await tempDir("picode-toggle-empty-");
    assert.deepEqual(listDisabledMarketplaceIdsSync(storageRoot), []);
    assert.equal(isMarketplaceSourceEnabled({ marketplace: "any", storageRoot }), true);
  });

  it("commits explicit target values idempotently and serially", async () => {
    const storageRoot = await tempDir("picode-toggle-state-");
    await disableSource(storageRoot, "alpha");
    await disableSource(storageRoot, "alpha");
    assert.deepEqual(listDisabledMarketplaceIdsSync(storageRoot), ["alpha"]);

    // 同一存储根的并发写入仍只留下唯一状态。
    await Promise.all([
      withPluginStorageLock(storageRoot, () =>
        setMarketplaceSourceEnabled({ enabled: false, marketplace: "beta", storageRoot }),
      ),
      withPluginStorageLock(storageRoot, () =>
        setMarketplaceSourceEnabled({ enabled: false, marketplace: "beta", storageRoot }),
      ),
    ]);
    assert.deepEqual(listDisabledMarketplaceIdsSync(storageRoot), ["alpha", "beta"]);

    await withPluginStorageLock(storageRoot, () =>
      setMarketplaceSourceEnabled({ enabled: true, marketplace: "alpha", storageRoot }),
    );
    assert.deepEqual(listDisabledMarketplaceIdsSync(storageRoot), ["beta"]);
    const parsed = JSON.parse(
      await readFile(join(storageRoot, "disabled_marketplaces.json"), "utf8"),
    ) as { disabledMarketplaceIds: string[]; version: number };
    assert.equal(parsed.version, 1);
  });

  it("ignores stale ids that no longer exist", async () => {
    const storageRoot = await tempDir("picode-toggle-stale-");
    await writeFile(
      join(storageRoot, "disabled_marketplaces.json"),
      JSON.stringify({ disabledMarketplaceIds: ["ghost"], version: 1 }),
      "utf8",
    );
    assert.equal(isMarketplaceSourceEnabled({ marketplace: "ghost", storageRoot }), false);
    await assert.rejects(
      ensureMarketplaceManifestAvailable({ marketplace: "ghost", storageRoot }),
      MarketplaceSourceDisabledError,
    );
  });

  it("keeps the disabled state across refresh and re-registration", async () => {
    const storageRoot = await tempDir("picode-toggle-keep-");
    const pluginDir = await writePluginDir(await tempDir("picode-toggle-plugin-"));
    const sourcePath = await writeMarketplaceSource("keep-market", [
      { name: "demo", source: { path: pluginDir, source: "directory" } },
    ]);
    const id = await registerMarketplace(storageRoot, sourcePath);
    await disableSource(storageRoot, id);

    // 刷新（updateMarketplace）不得清除状态，也不得回源。
    await assert.rejects(
      updateMarketplace({ marketplace: id, storageRoot }),
      MarketplaceSourceDisabledError,
    );
    assert.equal(isMarketplaceSourceEnabled({ marketplace: id, storageRoot }), false);

    // 显式重复登记已关闭来源：明确拒绝，且不得清除状态。
    await assert.rejects(
      registerMarketplace(storageRoot, sourcePath),
      MarketplaceSourceDisabledError,
    );
    assert.equal(isMarketplaceSourceEnabled({ marketplace: id, storageRoot }), false);
  });
});

describe("marketplace source enablement gates", () => {
  async function setupDisabledMarketplace(): Promise<{
    id: string;
    pluginDir: string;
    storageRoot: string;
  }> {
    const storageRoot = await tempDir("picode-toggle-gate-");
    const pluginDir = await writePluginDir(await tempDir("picode-toggle-gate-plugin-"));
    const sourcePath = await writeMarketplaceSource("gate-market", [
      { name: "demo", source: { path: pluginDir, source: "directory" } },
    ]);
    const id = await registerMarketplace(storageRoot, sourcePath);
    await disableSource(storageRoot, id);
    return { id, pluginDir, storageRoot };
  }

  it("rejects manifest access, install, preview and validation even with a cached catalog", async () => {
    const { id, storageRoot } = await setupDisabledMarketplace();

    await assert.rejects(
      ensureMarketplaceManifestAvailable({ marketplace: id, storageRoot }),
      MarketplaceSourceDisabledError,
    );
    await assert.rejects(
      installMarketplacePlugin({ marketplace: id, name: "demo", storageRoot }),
      MarketplaceSourceDisabledError,
    );
    await assert.rejects(
      previewMarketplacePluginInstall({ marketplace: id, name: "demo", storageRoot }),
      MarketplaceSourceDisabledError,
    );
    const validation = await validateMarketplacePlugin({ marketplace: id, name: "demo", storageRoot });
    assert.deepEqual(
      validation.map((diagnostic) => diagnostic.code),
      ["plugin_marketplace_source_disabled"],
    );
    assert.deepEqual(listInstalledPluginRecords(storageRoot), []);
  });

  it("rejects cross-marketplace dependencies from a disabled source", async () => {
    const storageRoot = await tempDir("picode-toggle-dep-");
    const pluginDir = await writePluginDir(await tempDir("picode-toggle-dep-plugin-"));
    const depSourcePath = await writeMarketplaceSource("dep-market", [
      { name: "dep", source: { path: pluginDir, source: "directory" } },
    ]);
    const depId = await registerMarketplace(storageRoot, depSourcePath);
    const parentSourcePath = await writeMarketplaceSource(
      "parent-market",
      [{ dependencies: [`dep@${depId}`], name: "parent", source: { path: pluginDir, source: "directory" } }],
      { allowCrossMarketplaceDependenciesOn: [depId] },
    );
    const parentId = await registerMarketplace(storageRoot, parentSourcePath);
    await disableSource(storageRoot, depId);

    await assert.rejects(
      previewMarketplacePluginInstall({ marketplace: parentId, name: "parent", storageRoot }),
      MarketplaceSourceDisabledError,
    );
    await assert.rejects(
      installMarketplacePlugin({ marketplace: parentId, name: "parent", storageRoot }),
      MarketplaceSourceDisabledError,
    );
    assert.deepEqual(listInstalledPluginRecords(storageRoot), []);
  });

  it("describes installed plugins from the local copy and stops回源 without one", async () => {
    const storageRoot = await tempDir("picode-toggle-describe-");
    const pluginDir = await writePluginDir(await tempDir("picode-toggle-describe-plugin-"));
    const sourcePath = await writeMarketplaceSource("describe-market", [
      { name: "demo", source: { path: pluginDir, source: "directory" } },
    ]);
    const id = await registerMarketplace(storageRoot, sourcePath);
    await installMarketplacePlugin({ marketplace: id, name: "demo", storageRoot });
    await disableSource(storageRoot, id);

    const installed = await describeMarketplacePlugin({
      marketplace: id,
      name: "demo",
      storageRoot,
    });
    assert.equal(
      installed.diagnostics.some(
        (diagnostic) => diagnostic.code === "plugin_marketplace_source_disabled",
      ),
      false,
    );

    const missing = await describeMarketplacePlugin({
      marketplace: id,
      name: "other",
      storageRoot,
    });
    assert.equal(
      missing.diagnostics.some(
        (diagnostic) => diagnostic.code === "plugin_marketplace_source_disabled",
      ),
      true,
    );
  });

  it("keeps new-address validation but rejects a recognized disabled id", async () => {
    const { id, storageRoot } = await setupDisabledMarketplace();
    const freshSource = await writeMarketplaceSource("fresh-market", [
      { name: "demo", source: { path: "skills/demo", source: "directory" } },
    ]);

    const diagnostics = await validateMarketplaceSource({
      source: { path: freshSource, source: "directory" },
      storageRoot,
    });
    assert.equal(
      diagnostics.some((diagnostic) => diagnostic.code === "plugin_marketplace_source_disabled"),
      false,
    );

    // 已识别的同 id 被关闭时，校验以诊断结束（不抛错，也不解析包源）。
    const recognized = await validateMarketplaceSource({
      expectedId: id,
      source: { path: freshSource, source: "directory" },
      storageRoot,
    });
    assert.deepEqual(
      recognized.map((diagnostic) => diagnostic.code),
      ["plugin_marketplace_source_disabled"],
    );

    // 未声明 expectedId 的地址，解析出同 id 后同样按关闭结束。
    const sameIdSource = await writeMarketplaceSource(id, [
      { name: "demo", source: { path: "skills/demo", source: "directory" } },
    ]);
    const anonymous = await validateMarketplaceSource({
      source: { path: sameIdSource, source: "directory" },
      storageRoot,
    });
    assert.deepEqual(
      anonymous.map((diagnostic) => diagnostic.code),
      ["plugin_marketplace_source_disabled"],
    );
  });
});
