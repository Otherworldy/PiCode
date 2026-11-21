import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { discoverNodePluginsSync } from "./index.js";
import {
  addMarketplace,
  installMarketplacePlugin,
  listInstalledPluginRecords,
  validateLocalPluginPath,
} from "./marketplace.js";

for (const { name, manifests, expected } of [
  {
    name: "PiCode manifest only",
    manifests: { ".picode-plugin/plugin.json": '{"name":"current"}' },
    expected: "current@inline",
  },
  {
    name: "ZCode manifest only",
    manifests: { ".zcode-plugin/plugin.json": '{"name":"legacy"}' },
    expected: "legacy@inline",
  },
  {
    name: "both manifests prefer PiCode",
    manifests: {
      ".picode-plugin/plugin.json": '{"name":"current"}',
      ".zcode-plugin/plugin.json": '{"name":"legacy"}',
    },
    expected: "current@inline",
  },
  {
    name: "invalid PiCode manifest is reported even when ZCode manifest exists",
    manifests: {
      ".picode-plugin/plugin.json": '{"name":"INVALID"}',
      ".zcode-plugin/plugin.json": '{"name":"legacy"}',
    },
    expected: null,
  },
  {
    name: "a directory at the PiCode manifest path prevents legacy fallback",
    manifests: {
      ".picode-plugin/plugin.json": null,
      ".zcode-plugin/plugin.json": '{"name":"legacy"}',
    },
    expected: null,
  },
]) {
  test(name, async (t) => {
    const storageRoot = await mkdtemp(join(tmpdir(), "picode-plugin-manifest-"));
    t.after(() => rm(storageRoot, { recursive: true, force: true }));
    const root = join(storageRoot, "plugin");
    for (const [path, contents] of Object.entries(manifests)) {
      if (contents === undefined) continue;
      const file = join(root, path);
      if (contents === null) {
        await mkdir(file, { recursive: true });
      } else {
        await mkdir(dirname(file), { recursive: true });
        await writeFile(file, contents);
      }
    }

    const discovered = discoverNodePluginsSync({
      config: {
        dirs: [root],
        enabled: true,
        enabledPlugins: {},
        extraKnownMarketplaces: {},
        options: {},
        suppressedBuiltins: [],
      },
      storageRoot,
      workingDirectory: root,
    });
    const diagnostics = await validateLocalPluginPath({ path: root, storageRoot });
    if (expected) {
      assert.deepEqual(discovered.plugins.map(({ id }) => id), [expected]);
      assert.deepEqual(diagnostics, []);
    } else {
      assert.deepEqual(discovered.plugins, []);
      assert.ok(discovered.diagnostics.some(({ code }) => code === "plugin_manifest_invalid"));
      assert.ok(diagnostics.some(({ code }) => code === "plugin_manifest_invalid"));
    }
  });
}

test("directory installation validates the preferred manifest and generates PiCode manifests", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "picode-plugin-market-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const marketplace = "test-market";
  const storageRoot = join(root, "storage");
  const sourceRoot = join(root, "marketplace");
  const candidate = join(sourceRoot, "candidate");
  const legacy = join(sourceRoot, "legacy", ".zcode-plugin");
  await mkdir(legacy, { recursive: true });
  await writeFile(join(legacy, "plugin.json"), '{"name":"different"}');
  await mkdir(join(candidate, ".picode-plugin"), { recursive: true });
  await mkdir(join(candidate, ".zcode-plugin"), { recursive: true });
  await mkdir(join(sourceRoot, "generated"), { recursive: true });
  await writeFile(join(candidate, ".picode-plugin", "plugin.json"), '{"name":"different"}');
  await writeFile(join(candidate, ".zcode-plugin", "plugin.json"), '{"name":"candidate"}');
  await writeFile(
    join(sourceRoot, "marketplace.json"),
    JSON.stringify({
      name: marketplace,
      plugins: [
        { name: "candidate", source: "./candidate" },
        { name: "legacy", source: "./legacy" },
        { name: "generated", source: "./generated", strict: false },
      ],
    }),
  );
  await addMarketplace({ source: { source: "directory", path: sourceRoot }, storageRoot });
  await assert.rejects(
    installMarketplacePlugin({ marketplace, name: "candidate", storageRoot }),
    /manifest name 'different' does not match marketplace entry 'candidate'/,
  );
  await assert.rejects(
    installMarketplacePlugin({ marketplace, name: "legacy", storageRoot }),
    /manifest name 'different' does not match marketplace entry 'legacy'/,
  );
  assert.deepEqual(listInstalledPluginRecords(storageRoot), []);

  await installMarketplacePlugin({ marketplace, name: "generated", storageRoot });
  const [installed] = listInstalledPluginRecords(storageRoot);
  assert.ok(installed);
  assert.ok(existsSync(join(installed.installPath, ".picode-plugin", "plugin.json")));
});
