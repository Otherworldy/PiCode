import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import {
  getPluginDataDir,
  grantPluginCapabilities,
  listInstalledPluginRecords,
  readPluginCapabilityGrants,
  withPluginStorageLock,
} from "@picode/adapters/plugins";
import { ZCODE_OFFICIAL_PLUGIN_MARKETPLACE } from "@picode/contracts";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { after, describe, it } from "node:test";
import {
  configureZCodePlugin,
  installZCodeLocalPlugin,
  listZCodePlugins,
  resetZCodePluginConfig,
  setZCodePluginEnabled,
  uninstallZCodeMarketplacePlugin,
} from "./plugins.js";

const roots: string[] = [];
after(async () => {
  for (const root of roots) await rm(root, { force: true, recursive: true });
});

async function tempDir(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

async function writePluginDir(root: string, manifest: Record<string, unknown>): Promise<string> {
  await mkdir(join(root, ".picode-plugin"), { recursive: true });
  await writeFile(
    join(root, ".picode-plugin", "plugin.json"),
    JSON.stringify(manifest, null, 2),
    "utf8",
  );
  return root;
}

/** 每个用例都用自己的 storage/config/workspace，绝不读写真实用户目录。 */
async function isolatedOptions(): Promise<{
  configPath: string;
  options: Parameters<typeof installZCodeLocalPlugin>[0];
}> {
  const root = await tempDir("picode-bootstrap-local-");
  const workspace = join(root, "workspace");
  const configPath = join(root, "config.json");
  await mkdir(workspace, { recursive: true });
  return {
    configPath,
    options: {
      env: {},
      pluginStorageRoot: join(root, "plugins"),
      userConfigPath: configPath,
      workingDirectory: workspace,
    },
  };
}

describe("bootstrap local plugin install", () => {
  it("queues configure and reset behind a mutation of the same plugin storage", async () => {
    const { configPath, options } = await isolatedOptions();
    const sourceRoot = await writePluginDir(await tempDir("picode-local-config-"), {
      name: "sample",
      version: "1.0.0",
    });
    await installZCodeLocalPlugin({ ...options, path: sourceRoot });
    const pluginId = "sample@picode-local";
    const storageRoot = options.pluginStorageRoot;
    assert.ok(storageRoot);

    let notifyEntered!: () => void;
    let unblock!: () => void;
    const entered = new Promise<void>((resolve) => {
      notifyEntered = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      unblock = resolve;
    });
    const previous = withPluginStorageLock(storageRoot, async () => {
      notifyEntered();
      await gate;
    });
    await entered;
    const configured = configureZCodePlugin({ ...options, pluginId, options: { region: "us" } });
    const reset = resetZCodePluginConfig({ ...options, pluginId });
    try {
      const finished = await Promise.race([
        Promise.all([configured, reset]).then(() => true),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 150)),
      ]);
      assert.equal(finished, false);
      assert.equal(
        JSON.parse(await readFile(configPath, "utf8")).plugins.enabledPlugins[pluginId],
        true,
      );
    } finally {
      unblock();
      await Promise.all([previous, configured, reset]);
    }
    const final = JSON.parse(await readFile(configPath, "utf8")).plugins ?? {};
    assert.equal(final.enabledPlugins?.[pluginId], undefined);
    assert.equal(final.options?.[pluginId], undefined);
  });

  it("installs a local directory as <name>@picode-local and enables it by default", async () => {
    const { configPath, options } = await isolatedOptions();
    assert.ok(options.workingDirectory);
    const sourceRoot = await writePluginDir(join(options.workingDirectory, "package"), {
      name: "sample",
      version: "1.0.0",
    });

    const result = await installZCodeLocalPlugin({
      ...options,
      path: relative(options.workingDirectory, sourceRoot),
    });

    assert.deepEqual(result.diagnostics, []);
    assert.deepEqual(result.dependencyClosure, ["sample@picode-local"]);
    const installed = result.installedPlugins[0];
    assert.ok(installed);
    assert.equal(installed.id, "sample@picode-local");
    assert.equal(installed.marketplace, "picode-local");
    assert.equal(installed.enabled, true);
    assert.equal(installed.scope, "user");

    const config = JSON.parse(await readFile(configPath, "utf8")) as {
      plugins?: { enabledPlugins?: Record<string, boolean> };
    };
    assert.equal(config.plugins?.enabledPlugins?.["sample@picode-local"], true);
    assert.deepEqual(
      listZCodePlugins(options)
        .plugins.filter((plugin) => plugin.marketplace === "picode-local")
        .map((plugin) => plugin.id),
      ["sample@picode-local"],
    );
  });

  it("keeps an explicit disabled choice when the package is imported again", async () => {
    const { options } = await isolatedOptions();
    const sourceRoot = await writePluginDir(await tempDir("picode-local-src-"), {
      name: "sample",
      version: "1.0.0",
    });
    await installZCodeLocalPlugin({ ...options, path: sourceRoot });
    await setZCodePluginEnabled({ ...options, enabled: false, plugin: "sample@picode-local" });

    const reinstalled = await installZCodeLocalPlugin({ ...options, path: sourceRoot });

    assert.deepEqual(reinstalled.diagnostics, []);
    assert.equal(reinstalled.installedPlugins[0]?.enabled, false);
  });

  it("requires new authorization after uninstall and import of identical content", async () => {
    const { options } = await isolatedOptions();
    const storageRoot = options.pluginStorageRoot;
    assert.ok(storageRoot);
    const sourceRoot = await writePluginDir(await tempDir("picode-local-src-"), {
      name: "sample",
      version: "1.0.0",
    });
    await installZCodeLocalPlugin({ ...options, path: sourceRoot });
    const [record] = listInstalledPluginRecords(storageRoot);
    assert.ok(record);
    await grantPluginCapabilities({
      capabilities: ["ask"],
      storageRoot,
      target: {
        officialMarketplace: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
        record,
        rootPath: record.installPath,
      },
    });

    assert.ok(await uninstallZCodeMarketplacePlugin({ ...options, pluginId: record.id }));
    await installZCodeLocalPlugin({ ...options, path: sourceRoot });
    assert.equal(readPluginCapabilityGrants(storageRoot).plugins[record.id], undefined);
  });

  for (const keepData of [true, undefined]) {
    it(`retains configuration and private data only when requested (${keepData})`, async () => {
      const { configPath, options } = await isolatedOptions();
      const storageRoot = options.pluginStorageRoot;
      assert.ok(storageRoot);
      const sourceRoot = await writePluginDir(await tempDir("picode-local-src-"), {
        name: "sample",
        version: "1.0.0",
      });
      const pluginId = "sample@picode-local";
      await installZCodeLocalPlugin({ ...options, path: sourceRoot });
      await writeFile(
        configPath,
        JSON.stringify({
          plugins: {
            enabledPlugins: { [pluginId]: false },
            options: { [pluginId]: { color: "blue" } },
          },
        }),
      );
      const dataDir = getPluginDataDir(storageRoot, pluginId);
      await mkdir(dataDir, { recursive: true });
      const dataPath = join(dataDir, "fixture.json");
      await writeFile(dataPath, "{}");
      const [record] = listInstalledPluginRecords(storageRoot);
      assert.ok(record);
      await grantPluginCapabilities({
        capabilities: ["ask"],
        storageRoot,
        target: {
          officialMarketplace: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
          record,
          rootPath: record.installPath,
        },
      });

      assert.ok(await uninstallZCodeMarketplacePlugin({ ...options, pluginId, keepData }));

      const uninstalled = JSON.parse(await readFile(configPath, "utf8"));
      assert.equal(uninstalled.plugins?.enabledPlugins?.[pluginId], undefined);
      const expected = keepData ? { color: "blue" } : undefined;
      assert.deepEqual(uninstalled.plugins?.options?.[pluginId], expected);
      if (keepData) assert.equal(await readFile(dataPath, "utf8"), "{}");
      else await assert.rejects(readFile(dataPath), { code: "ENOENT" });

      const reinstalled = await installZCodeLocalPlugin({ ...options, path: sourceRoot });
      assert.equal(reinstalled.installedPlugins[0]?.enabled, true);
      const config = JSON.parse(await readFile(configPath, "utf8"));
      assert.deepEqual(config.plugins?.options?.[pluginId], expected);
      assert.equal(readPluginCapabilityGrants(storageRoot).plugins[pluginId], undefined);
    });
  }

  it("reports an invalid package as a diagnostic and leaves no install behind", async () => {
    const { options } = await isolatedOptions();
    const emptyRoot = await tempDir("picode-local-empty-");

    const result = await installZCodeLocalPlugin({ ...options, path: emptyRoot });

    assert.equal(result.installedPlugins.length, 0);
    assert.equal(result.diagnostics[0]?.severity, "error");
    assert.equal(result.diagnostics[0]?.code, "plugin_manifest_not_found");
    assert.deepEqual(
      listZCodePlugins(options).plugins.filter((plugin) => plugin.marketplace === "picode-local"),
      [],
    );
  });
});
