import assert from "node:assert/strict";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import {
  collectSeaOfficialPluginAssets,
  officialSeaPlugins,
  seaOfficialPluginAssetPrefix,
} from "./sea-official-plugin-assets.mjs";

const canonicalPath = ".picode-plugin/plugin.json";
const legacyPath = ".zcode-plugin/plugin.json";

test("SEA distribution requires and embeds the canonical manifest for every official plugin", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "picode-sea-manifest-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const stagingDirectory = join(root, "staging");
  for (const plugin of officialSeaPlugins) {
    for (const path of [
      canonicalPath,
      legacyPath,
      ...(plugin.requiredSeedPaths ?? []),
      ...(plugin.requiredRuntimePaths ?? []),
    ]) {
      const assetPath = join(root, plugin.rootPath, path);
      await mkdir(dirname(assetPath), { recursive: true });
      await writeFile(assetPath, JSON.stringify({ name: plugin.name }));
    }
  }

  const { assets, manifest } = await collectSeaOfficialPluginAssets({
    requireRuntime: true,
    root,
    stagingDirectory,
  });
  assert.equal(manifest.plugins.length, officialSeaPlugins.length);
  for (const plugin of manifest.plugins) {
    const prefix = `${seaOfficialPluginAssetPrefix}${plugin.marketplace}/${plugin.name}/${plugin.version}/`;
    assert.ok(assets[`${prefix}${canonicalPath}`]);
    assert.ok(plugin.files.some((file) => file.path === canonicalPath));
    assert.equal(assets[`${prefix}${legacyPath}`], undefined);
  }

  const [plugin] = officialSeaPlugins;
  const pluginManifestPath = join(root, plugin.rootPath, canonicalPath);
  await writeFile(pluginManifestPath, "{");
  await assert.rejects(
    collectSeaOfficialPluginAssets({ root, stagingDirectory }),
    /invalid JSON.*\.picode-plugin[\\/]plugin\.json/,
  );
  await writeFile(pluginManifestPath, JSON.stringify({ name: "wrong-plugin" }));
  await assert.rejects(
    collectSeaOfficialPluginAssets({ root, stagingDirectory }),
    /expected name "visualize".*\.picode-plugin[\\/]plugin\.json/,
  );
  await rename(pluginManifestPath, join(root, "removed-plugin.json"));
  await assert.rejects(
    collectSeaOfficialPluginAssets({ root, stagingDirectory }),
    /\.picode-plugin[\\/]plugin\.json/,
  );
});
