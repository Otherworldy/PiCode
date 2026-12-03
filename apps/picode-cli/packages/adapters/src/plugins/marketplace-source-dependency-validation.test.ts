import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { withPluginStorageLock } from "./plugin-storage-lock.js";
import {
  addMarketplace,
  setMarketplaceSourceEnabled,
  validateMarketplacePlugin,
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

async function writeMarketplaceSource(
  id: string,
  plugins: Array<Record<string, unknown>>,
  extra: Record<string, unknown> = {},
): Promise<string> {
  const root = await tempDir(`picode-toggle-dep-${id}-`);
  await writeFile(
    join(root, "marketplace.json"),
    JSON.stringify({ name: id, plugins, ...extra }, null, 2),
    "utf8",
  );
  return root;
}

describe("dependency validation with a closed source", () => {
  it("stops before resolving a closed dependency's package source", async () => {
    const storageRoot = await tempDir("picode-toggle-dep-validate-");
    const missingRoot = await tempDir("picode-toggle-missing-");
    await mkdir(missingRoot, { recursive: true });
    const missing = join(missingRoot, "absent");

    const depSourcePath = await writeMarketplaceSource("dep-market", [
      { name: "dep", source: { path: missing, source: "directory" } },
    ]);
    const dep = await addMarketplace({
      source: { path: depSourcePath, source: "directory" },
      storageRoot,
    });
    const parentSourcePath = await writeMarketplaceSource(
      "parent-market",
      [
        {
          dependencies: [`dep@${dep.id}`],
          name: "parent",
          source: { path: missing, source: "directory" },
        },
      ],
      { allowCrossMarketplaceDependenciesOn: [dep.id] },
    );
    const parent = await addMarketplace({
      source: { path: parentSourcePath, source: "directory" },
      storageRoot,
    });
    await withPluginStorageLock(storageRoot, () =>
      setMarketplaceSourceEnabled({ enabled: false, marketplace: dep.id, storageRoot }),
    );

    const diagnostics = await validateMarketplacePlugin({
      marketplace: parent.id,
      name: "parent",
      storageRoot,
    });
    // 只剩“来源已关闭”：不得出现包源缺失/根目录不存在一类解析结果。
    assert.deepEqual(
      diagnostics.map((diagnostic) => diagnostic.code),
      ["plugin_marketplace_source_disabled"],
    );
  });
});
