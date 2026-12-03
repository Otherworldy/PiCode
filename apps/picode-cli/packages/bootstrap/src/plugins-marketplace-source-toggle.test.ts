import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { isMarketplaceSourceEnabled, loadKnownMarketplacesSync } from "@picode/adapters/plugins";
import {
  PICODE_OFFICIAL_PLUGIN_MARKETPLACE_ID,
  ZCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID,
} from "@picode/shared";
import {
  addZCodePluginMarketplace,
  getZCodePluginsOverview,
  getZCodePluginsOverviewWithSources,
  installZCodeMarketplacePlugin,
  removeZCodePluginMarketplace,
  setZCodeMarketplaceSourceEnabled,
  updateZCodePluginMarketplace,
  validateZCodePlugin,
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

async function writeMarketplaceSource(id: string): Promise<string> {
  const root = await tempDir(`picode-bootstrap-toggle-${id}-`);
  // 预览/安装要求来源里的插件条目本身可解析，否则拿到的是插件校验诊断而不是开关门禁。
  // 条目路径按 Host 约定写成绝对目录，避免被解析成工作目录下的相对路径。
  const pluginDir = join(root, "plugins", "demo");
  await mkdir(join(pluginDir, "skills", "demo"), { recursive: true });
  await writeFile(join(pluginDir, "skills", "demo", "SKILL.md"), "# demo\n", "utf8");
  await writeFile(
    join(root, "marketplace.json"),
    JSON.stringify(
      {
        name: id,
        plugins: [{ name: "demo", source: { path: pluginDir, source: "directory" } }],
      },
      null,
      2,
    ),
    "utf8",
  );
  return root;
}

async function isolatedOptions(): Promise<{
  configPath: string;
  options: {
    env: Record<string, string>;
    pluginStorageRoot: string;
    userConfigPath: string;
    workingDirectory: string;
  };
}> {
  const root = await tempDir("picode-bootstrap-toggle-root-");
  const workspace = join(root, "workspace");
  await mkdir(workspace, { recursive: true });
  return {
    configPath: join(root, "config.json"),
    options: {
      env: {},
      pluginStorageRoot: join(root, "plugins"),
      userConfigPath: join(root, "config.json"),
      workingDirectory: workspace,
    },
  };
}

async function declareMarketplace(
  configPath: string,
  id: string,
  sourcePath: string,
): Promise<void> {
  await writeFile(
    configPath,
    JSON.stringify(
      {
        plugins: {
          extraKnownMarketplaces: { [id]: { source: { path: sourcePath, source: "directory" } } },
        },
      },
      null,
      2,
    ),
    "utf8",
  );
}

describe("marketplace source toggles in the Host projection", () => {
  it("keeps summaries, drops catalog entries and reports disabled sources separately", async () => {
    const { options } = await isolatedOptions();
    const sourcePath = await writeMarketplaceSource("toggle-market");
    const record = await addZCodePluginMarketplace({ ...options, source: sourcePath });

    const enabled = getZCodePluginsOverviewWithSources(options);
    assert.equal(
      enabled.marketplaceSources.find((source) => source.id === record.id)?.enabled,
      true,
    );
    assert.equal(
      enabled.overview.availablePlugins.some((plugin) => plugin.marketplace === record.id),
      true,
    );

    await setZCodeMarketplaceSourceEnabled({
      ...options,
      enabled: false,
      marketplace: record.id,
    });

    const disabled = getZCodePluginsOverviewWithSources(options);
    assert.equal(
      disabled.marketplaceSources.find((source) => source.id === record.id)?.enabled,
      false,
    );
    // 摘要保留（来源管理仍要渲染这一行），条目不再进入可安装目录。
    assert.equal(
      disabled.overview.marketplaces.some((marketplace) => marketplace.id === record.id),
      true,
    );
    assert.equal(
      disabled.overview.availablePlugins.some((plugin) => plugin.marketplace === record.id),
      false,
    );
    // 旧读方法形状不变，且与新方法共用同一份目录构造。
    const legacy = getZCodePluginsOverview(options);
    assert.deepEqual(legacy, disabled.overview);
    assert.equal("marketplaceSources" in legacy, false);
  });

  it("rejects an explicit refresh and skips disabled sources in a full refresh", async () => {
    const { options } = await isolatedOptions();
    const sourcePath = await writeMarketplaceSource("refresh-market");
    const record = await addZCodePluginMarketplace({ ...options, source: sourcePath });
    // 全部来源关闭：全量刷新必须一个请求都不发，否则默认官方来源会联网。
    for (const marketplace of [
      record.id,
      PICODE_OFFICIAL_PLUGIN_MARKETPLACE_ID,
      ZCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID,
    ]) {
      await setZCodeMarketplaceSourceEnabled({ ...options, enabled: false, marketplace });
    }

    const explicit = await updateZCodePluginMarketplace({ ...options, marketplace: record.id });
    assert.deepEqual(explicit.marketplaces, []);
    assert.deepEqual(
      explicit.diagnostics.map((diagnostic) => diagnostic.code),
      ["plugin_marketplace_source_disabled"],
    );

    const full = await updateZCodePluginMarketplace(options);
    assert.deepEqual(full.marketplaces, []);
    assert.deepEqual(full.diagnostics, []);
  });

  it("accepts idempotent target values and rejects unknown sources", async () => {
    const { options } = await isolatedOptions();
    const sourcePath = await writeMarketplaceSource("idempotent-market");
    const record = await addZCodePluginMarketplace({ ...options, source: sourcePath });

    await setZCodeMarketplaceSourceEnabled({ ...options, enabled: false, marketplace: record.id });
    await setZCodeMarketplaceSourceEnabled({ ...options, enabled: false, marketplace: record.id });
    assert.equal(isMarketplaceSourceEnabled({ marketplace: record.id, storageRoot: options.pluginStorageRoot }), false);

    await assert.rejects(
      setZCodeMarketplaceSourceEnabled({ ...options, enabled: true, marketplace: "missing-market" }),
      /Marketplace not found: missing-market/,
    );
  });

  it("toggles a source that only exists as a config declaration", async () => {
    const { configPath, options } = await isolatedOptions();
    const sourcePath = await writeMarketplaceSource("declared-market");
    await declareMarketplace(configPath, "declared-market", sourcePath);

    const before = getZCodePluginsOverviewWithSources(options);
    assert.equal(
      before.marketplaceSources.find((source) => source.id === "declared-market")?.enabled,
      true,
    );

    await setZCodeMarketplaceSourceEnabled({
      ...options,
      enabled: false,
      marketplace: "declared-market",
    });
    const after = getZCodePluginsOverviewWithSources(options);
    assert.equal(
      after.marketplaceSources.find((source) => source.id === "declared-market")?.enabled,
      false,
    );
  });

  it("clears the state only when the source really disappears", async () => {
    const { configPath, options } = await isolatedOptions();
    const sourcePath = await writeMarketplaceSource("lifecycle-market");
    const first = await addZCodePluginMarketplace({ ...options, source: sourcePath });
    await setZCodeMarketplaceSourceEnabled({ ...options, enabled: false, marketplace: first.id });

    // 真正移除（无声明）后状态清除，重新添加回到默认开启。
    await removeZCodePluginMarketplace({ ...options, marketplace: first.id });
    assert.equal(
      isMarketplaceSourceEnabled({ marketplace: first.id, storageRoot: options.pluginStorageRoot }),
      true,
    );
    await addZCodePluginMarketplace({ ...options, source: sourcePath });
    assert.equal(
      isMarketplaceSourceEnabled({ marketplace: first.id, storageRoot: options.pluginStorageRoot }),
      true,
    );

    // 重复登记已关闭来源：明确拒绝，且不得重置关闭状态。
    await setZCodeMarketplaceSourceEnabled({ ...options, enabled: false, marketplace: first.id });
    await assert.rejects(
      addZCodePluginMarketplace({ ...options, source: sourcePath }),
      /Marketplace source is disabled/,
    );
    assert.equal(
      isMarketplaceSourceEnabled({ marketplace: first.id, storageRoot: options.pluginStorageRoot }),
      false,
    );

    // 声明仍在时的移除不算消失：关闭状态保留。
    await declareMarketplace(configPath, first.id, sourcePath);
    await removeZCodePluginMarketplace({ ...options, marketplace: first.id });
    assert.equal(
      isMarketplaceSourceEnabled({ marketplace: first.id, storageRoot: options.pluginStorageRoot }),
      false,
    );
  });
});

describe("marketplace source toggles in install and registration", () => {
  it("rejects a duplicate explicit add of a disabled source", async () => {
    const { options } = await isolatedOptions();
    const sourcePath = await writeMarketplaceSource("duplicate-market");
    const record = await addZCodePluginMarketplace({ ...options, source: sourcePath });
    await setZCodeMarketplaceSourceEnabled({ ...options, enabled: false, marketplace: record.id });
    await assert.rejects(
      addZCodePluginMarketplace({ ...options, source: sourcePath }),
      /Marketplace source is disabled/,
    );
    assert.equal(isMarketplaceSourceEnabled({ marketplace: record.id, storageRoot: options.pluginStorageRoot }), false);
  });

  it("rejects a market install from a disabled source", async () => {
    const { options } = await isolatedOptions();
    const sourcePath = await writeMarketplaceSource("install-market");
    const record = await addZCodePluginMarketplace({ ...options, source: sourcePath });
    await setZCodeMarketplaceSourceEnabled({ ...options, enabled: false, marketplace: record.id });
    await assert.rejects(
      installZCodeMarketplacePlugin({
        ...options,
        marketplace: record.id,
        pluginName: "demo",
        workingDirectory: options.workingDirectory,
      }),
      /Marketplace source is disabled/,
    );
  });
});

describe("disabled sources cannot be re-registered or installed", () => {
  it("rejects an explicit add of a disabled source that only exists as a declaration", async () => {
    const { configPath, options } = await isolatedOptions();
    const sourcePath = await writeMarketplaceSource("declared-market");
    // 只声明、不物化：known 登记里没有它。这曾经绕过重复登记门禁。
    await declareMarketplace(configPath, "declared-market", sourcePath);
    await setZCodeMarketplaceSourceEnabled({
      ...options,
      enabled: false,
      marketplace: "declared-market",
    });

    await assert.rejects(
      addZCodePluginMarketplace({ ...options, source: sourcePath }),
      /Marketplace source is disabled/,
    );
    // dryRun 也必须按来源已关闭结束，不能返回可添加的伪回执。
    await assert.rejects(
      addZCodePluginMarketplace({ ...options, dryRun: true, source: sourcePath }),
      /Marketplace source is disabled/,
    );
    assert.equal(
      isMarketplaceSourceEnabled({ marketplace: "declared-market", storageRoot: options.pluginStorageRoot }),
      false,
    );
  });

  it("rejects a preview confirmed before the source was disabled, without writing install records", async () => {
    const { options } = await isolatedOptions();
    const sourcePath = await writeMarketplaceSource("stale-preview-market");
    const record = await addZCodePluginMarketplace({ ...options, source: sourcePath });
    const preview = await installZCodeMarketplacePlugin({
      ...options,
      marketplace: record.id,
      pluginName: "demo",
      review: "preview",
      workingDirectory: options.workingDirectory,
    });
    assert.ok(preview.reviewedPlugins, JSON.stringify(preview.diagnostics));
    assert.equal(preview.reviewedPlugins.length, 1);
    await setZCodeMarketplaceSourceEnabled({ ...options, enabled: false, marketplace: record.id });

    // 关闭前打开的预览：最终确认必须被拒，且不写安装记录。
    await assert.rejects(
      installZCodeMarketplacePlugin({
        ...options,
        marketplace: record.id,
        pluginName: "demo",
        review: preview.reviewedPlugins,
        workingDirectory: options.workingDirectory,
      }),
      /Marketplace source is disabled/,
    );
    const installed = getZCodePluginsOverview(options).installedPlugins;
    assert.equal(
      installed.some((plugin) => plugin.id === `demo@${record.id}`),
      false,
    );
  });
});

describe("disabled declared sources are not materialized", () => {
  it("refuses to refresh or materialize a declared-only disabled source", async () => {
    const { configPath, options } = await isolatedOptions();
    const sourcePath = await writeMarketplaceSource("declared-refresh-market");
    await declareMarketplace(configPath, "declared-refresh-market", sourcePath);
    await setZCodeMarketplaceSourceEnabled({
      ...options,
      enabled: false,
      marketplace: "declared-refresh-market",
    });

    const result = await updateZCodePluginMarketplace({
      ...options,
      marketplace: "declared-refresh-market",
    });
    assert.deepEqual(
      result.diagnostics.map((diagnostic) => diagnostic.code),
      ["plugin_marketplace_source_disabled"],
    );
    // 拒绝必须落在落盘之前：声明没有被物化成 known 记录。
    assert.equal(
      loadKnownMarketplacesSync(options.pluginStorageRoot).some(
        (record) => record.id === "declared-refresh-market",
      ),
      false,
    );
  });
});

describe("source state surfaces as its own diagnostic", () => {
  it("keeps the disabled code when validating a plugin from a closed source", async () => {
    const { options } = await isolatedOptions();
    const sourcePath = await writeMarketplaceSource("validate-market");
    const record = await addZCodePluginMarketplace({ ...options, source: sourcePath });
    await setZCodeMarketplaceSourceEnabled({ ...options, enabled: false, marketplace: record.id });

    // 真实 plugins/validate 路径：来源关闭不能被降级成「市场无效」。
    const diagnostics = await validateZCodePlugin({
      ...options,
      marketplace: record.id,
      pluginName: "demo",
    });
    assert.deepEqual(
      diagnostics.map((diagnostic) => diagnostic.code),
      ["plugin_marketplace_source_disabled"],
      JSON.stringify(diagnostics),
    );
  });
});

describe("add dryRun stays manifest-only", () => {
  it("does not resolve plugin package sources during a preview", async () => {
    const { options } = await isolatedOptions();
    const root = await tempDir("picode-bootstrap-toggle-dryrun-");
    await writeFile(
      join(root, "marketplace.json"),
      JSON.stringify({
        name: "dryrun-market",
        plugins: [
          { name: "demo", source: { path: join(root, "missing-plugin-dir"), source: "directory" } },
        ],
      }),
      "utf8",
    );
    // 包路径不存在：真校验会报错，dryRun 只读 manifest，因此必须成功。
    const summary = await addZCodePluginMarketplace({ ...options, dryRun: true, source: root });
    assert.equal(summary.id, "dry-run");
    assert.equal(
      loadKnownMarketplacesSync(options.pluginStorageRoot).some(
        (record) => record.id === "dryrun-market",
      ),
      false,
    );
  });

  it("ignores a closed dependency market when previewing the new source", async () => {
    const { configPath, options } = await isolatedOptions();
    const depSource = await writeMarketplaceSource("closed-dep-market");
    await declareMarketplace(configPath, "closed-dep-market", depSource);
    await setZCodeMarketplaceSourceEnabled({
      ...options,
      enabled: false,
      marketplace: "closed-dep-market",
    });
    const parentRoot = await tempDir("picode-bootstrap-toggle-parent-");
    const pluginDir = join(parentRoot, "plugins", "demo");
    await mkdir(join(pluginDir, "skills", "demo"), { recursive: true });
    await writeFile(join(pluginDir, "skills", "demo", "SKILL.md"), "# demo\n", "utf8");
    await writeFile(
      join(parentRoot, "marketplace.json"),
      JSON.stringify({
        name: "parent-market",
        allowCrossMarketplaceDependenciesOn: ["closed-dep-market"],
        plugins: [
          {
            name: "demo",
            dependencies: ["demo@closed-dep-market"],
            source: { path: pluginDir, source: "directory" },
          },
        ],
      }),
      "utf8",
    );
    // 依赖市场关闭是依赖解析的事，不应把「要添加的市场」判成关闭。
    const summary = await addZCodePluginMarketplace({ ...options, dryRun: true, source: parentRoot });
    assert.equal(summary.id, "dry-run");
  });

  it("lets a stale orphan id through and clears it on a real add", async () => {
    const { options } = await isolatedOptions();
    const sourcePath = await writeMarketplaceSource("orphan-market");
    await mkdir(options.pluginStorageRoot, { recursive: true });
    await writeFile(
      join(options.pluginStorageRoot, "disabled_marketplaces.json"),
      JSON.stringify({ disabledMarketplaceIds: ["orphan-market"], version: 1 }),
      "utf8",
    );
    // 孤儿记录（既不在 known 也不在声明）不是「重复登记已关闭来源」。
    const summary = await addZCodePluginMarketplace({ ...options, dryRun: true, source: sourcePath });
    assert.equal(summary.id, "dry-run");
    const record = await addZCodePluginMarketplace({ ...options, source: sourcePath });
    assert.equal(
      isMarketplaceSourceEnabled({ marketplace: record.id, storageRoot: options.pluginStorageRoot }),
      true,
    );
  });
});
