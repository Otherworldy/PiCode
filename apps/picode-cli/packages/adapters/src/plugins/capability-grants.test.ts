import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { ZCODE_OFFICIAL_PLUGIN_MARKETPLACE } from "@picode/contracts";
import {
  forgetPluginCapabilityGrants,
  grantPluginCapabilities,
  readPluginCapabilityGrants,
  revokePluginCapabilities,
} from "./capability-grants.js";
import { computePluginInstallDigest } from "./install-digest.js";
import type { InstalledPluginRecord } from "./marketplace.js";

const roots: string[] = [];
after(async () => {
  for (const root of roots) await rm(root, { force: true, recursive: true });
});

async function tempDir(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

async function makeInstallTree(root: string, files: Record<string, string>): Promise<void> {
  for (const [relPath, content] of Object.entries(files)) {
    const full = join(root, relPath);
    await mkdir(join(full, ".."), { recursive: true });
    await writeFile(full, content);
  }
}

function zipRecord(overrides: Partial<InstalledPluginRecord> = {}): InstalledPluginRecord {
  return {
    id: "sample@remote",
    name: "sample",
    marketplace: "remote",
    version: "1.0.0",
    installPath: "/tmp/sample",
    installedAt: "2026-01-01T00:00:00.000Z",
    scope: "user",
    source: { source: "url", type: "zip", url: "https://example.test/sample.zip", sha256: "a".repeat(64) },
    ...overrides,
  };
}

describe("plugin install digest", () => {
  it("is stable across order and changes with content", async () => {
    const first = await tempDir("picode-digest-a-");
    const second = await tempDir("picode-digest-b-");
    const files = {
      ".zcode-plugin/plugin.json": '{"name":"sample"}',
      "dist/server.mjs": "console.log('a')",
    };
    await makeInstallTree(first, files);
    // 反向写入顺序不影响摘要。
    await makeInstallTree(second, {
      "dist/server.mjs": files["dist/server.mjs"],
      ".zcode-plugin/plugin.json": files[".zcode-plugin/plugin.json"],
    });
    const digest = computePluginInstallDigest(first);
    assert.equal(computePluginInstallDigest(second), digest);

    await writeFile(join(first, "dist/server.mjs"), "console.log('b')");
    assert.notEqual(computePluginInstallDigest(first), digest);
  });

  it("rejects symlinks instead of following them", async () => {
    const root = await tempDir("picode-digest-link-");
    await makeInstallTree(root, { "plugin.json": "{}" });
    const outside = await tempDir("picode-digest-outside-");
    await writeFile(join(outside, "secret.txt"), "secret");
    const link = join(root, "linked.txt");
    try {
      await symlink(join(outside, "secret.txt"), link);
    } catch {
      // Windows 无权限建链接时跳过：契约本身已由 lstat 分支拒绝。
      return;
    }
    assert.throws(() => computePluginInstallDigest(root), /symbolic link/);
  });
});

describe("plugin capability grants", () => {
  it("grants only for eligible sources and binds the install digest", async () => {
    const storageRoot = await tempDir("picode-grants-");
    const installRoot = await tempDir("picode-grants-install-");
    await makeInstallTree(installRoot, { "plugin.json": '{"name":"sample"}' });

    const result = await grantPluginCapabilities({
      capabilities: ["ask", "status"],
      storageRoot,
      target: {
        officialMarketplace: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
        record: zipRecord({ installPath: installRoot }),
        rootPath: installRoot,
      },
    });
    assert.equal(result.record.epoch, 1);
    assert.deepEqual(result.record.capabilities, ["ask", "status"]);
    assert.equal(result.record.sourceKind, "zip");
    assert.equal(result.record.artifactDigest, "a".repeat(64));
    assert.equal(result.record.installDigest, computePluginInstallDigest(installRoot));

    const persisted = readPluginCapabilityGrants(storageRoot);
    assert.equal(persisted.plugins["sample@remote"]?.epoch, 1);
  });

  it("refuses a mutable source such as a local directory", async () => {
    const storageRoot = await tempDir("picode-grants-dir-");
    const installRoot = await tempDir("picode-grants-dir-install-");
    await assert.rejects(
      grantPluginCapabilities({
        capabilities: ["ask"],
        storageRoot,
        target: {
          officialMarketplace: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
          record: zipRecord({ source: { source: "directory", path: installRoot } }),
          rootPath: installRoot,
        },
      }),
      /not eligible/,
    );
    assert.deepEqual(readPluginCapabilityGrants(storageRoot).plugins, {});
  });

  it("refuses to grant when the installed content already changed", async () => {
    const storageRoot = await tempDir("picode-grants-stale-");
    const installRoot = await tempDir("picode-grants-stale-install-");
    await makeInstallTree(installRoot, { "plugin.json": '{"name":"sample"}' });
    await assert.rejects(
      grantPluginCapabilities({
        capabilities: ["ask"],
        expectedInstallDigest: "f".repeat(64),
        storageRoot,
        target: {
          officialMarketplace: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
          record: zipRecord(),
          rootPath: installRoot,
        },
      }),
      /changed since it was reviewed/,
    );
  });

  it("bumps the epoch on revoke and forgets grants on uninstall", async () => {
    const storageRoot = await tempDir("picode-grants-revoke-");
    const installRoot = await tempDir("picode-grants-revoke-install-");
    await makeInstallTree(installRoot, { "plugin.json": '{"name":"sample"}' });
    await grantPluginCapabilities({
      capabilities: ["ask", "status", "backgroundWork"],
      storageRoot,
      target: {
        officialMarketplace: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
        record: zipRecord({ installPath: installRoot }),
        rootPath: installRoot,
      },
    });

    const revoked = await revokePluginCapabilities({
      capabilities: ["status"],
      pluginId: "sample@remote",
      storageRoot,
    });
    assert.equal(revoked.record?.epoch, 2);
    assert.deepEqual(revoked.record?.capabilities, ["ask", "backgroundWork"]);

    const cleared = await revokePluginCapabilities({
      pluginId: "sample@remote",
      storageRoot,
    });
    assert.deepEqual(cleared.record?.capabilities, []);
    assert.equal(cleared.record?.epoch, 3);

    await forgetPluginCapabilityGrants({ pluginId: "sample@remote", storageRoot });
    assert.deepEqual(readPluginCapabilityGrants(storageRoot).plugins, {});
  });

  it("restarts from an empty capability set when the install content changes", async () => {
    const storageRoot = await tempDir("picode-grants-reinstall-");
    const installRoot = await tempDir("picode-grants-reinstall-install-");
    await makeInstallTree(installRoot, { "plugin.json": '{"name":"sample"}' });
    await grantPluginCapabilities({
      capabilities: ["ask"],
      storageRoot,
      target: {
        officialMarketplace: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
        record: zipRecord({ installPath: installRoot }),
        rootPath: installRoot,
      },
    });

    await writeFile(join(installRoot, "plugin.json"), '{"name":"sample","version":"2.0.0"}');
    const regranted = await grantPluginCapabilities({
      capabilities: ["status"],
      storageRoot,
      target: {
        officialMarketplace: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
        record: zipRecord({ installPath: installRoot, version: "2.0.0" }),
        rootPath: installRoot,
      },
    });
    // 旧安装的 ask 不继承：内容变了要重新确认。
    assert.deepEqual(regranted.record.capabilities, ["status"]);
    assert.equal(regranted.record.epoch, 2);
  });

  it("accepts host-seeded official plugins", async () => {
    const storageRoot = await tempDir("picode-grants-official-");
    const installRoot = await tempDir("picode-grants-official-install-");
    await makeInstallTree(installRoot, { "plugin.json": '{"name":"official"}' });
    const result = await grantPluginCapabilities({
      capabilities: ["review"],
      storageRoot,
      target: {
        officialMarketplace: "official-plugins",
        record: zipRecord({
          id: "official@official-plugins",
          marketplace: "official-plugins",
          source: undefined,
        }),
        rootPath: installRoot,
      },
    });
    assert.equal(result.record.sourceKind, "official");
  });
});