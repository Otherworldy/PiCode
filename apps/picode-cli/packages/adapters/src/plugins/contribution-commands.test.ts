import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import {
  ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
  type CustomCommandDiagnostic,
  type PluginLoadOutcome,
} from "@picode/contracts";
import { createNodeCustomCommandAdapter } from "../commands/index.js";
import {
  grantPluginCapabilities,
  readPluginCapabilityGrants,
  revokePluginCapabilities,
} from "./capability-grants.js";
import { discoverNodePluginsSync } from "./index.js";
import { installLocalPlugin } from "./local-install.js";
import { reviewPluginInstallTree } from "./install-review.js";
import { getPluginDataDir, type InstalledPluginRecord } from "./marketplace.js";

/**
 * 声明式 `kind: "command"` 贡献的适配器验收（见
 * docs/specs/picode-native-plugin-command-contribution.md）。
 *
 * 用真实安装记录、真实授权库存与真实生成目录验证授权门槛、撤销、停用、
 * 摘要漂移与命名冲突；命令是否可用一律由既有命令所有者（custom command adapter）
 * 从 discovery 交出的 commandRoots 判定，不另建夹具解析器。
 */

const roots: string[] = [];
after(async () => {
  for (const root of roots) await rm(root, { force: true, recursive: true });
});

async function tempDir(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

async function writePluginRoot(
  root: string,
  manifest: Record<string, unknown>,
  files: Record<string, string> = {},
): Promise<string> {
  await mkdir(join(root, ".picode-plugin"), { recursive: true });
  await writeFile(
    join(root, ".picode-plugin", "plugin.json"),
    JSON.stringify(manifest, null, 2),
    "utf8",
  );
  for (const [relPath, content] of Object.entries(files)) {
    const target = join(root, relPath);
    await mkdir(join(target, ".."), { recursive: true });
    await writeFile(target, content, "utf8");
  }
  return root;
}

const CONTRIBUTION_DIR = "generated-contribution-commands";

const COMMAND_ENTRY = {
  id: "review-pr",
  kind: "command",
  prompt: "Review the pull request and list blocking issues.",
  title: "Review PR",
} as const;

interface InstalledFixture {
  dataPath: string;
  home: string;
  installPath: string;
  pluginId: string;
  record: InstalledPluginRecord;
  storageRoot: string;
  workspace: string;
}

async function installFixture(input: {
  manifest: Record<string, unknown>;
  files?: Record<string, string>;
}): Promise<InstalledFixture> {
  const storageRoot = await tempDir("picode-command-storage-");
  const sourceRoot = await writePluginRoot(
    await tempDir("picode-command-source-"),
    input.manifest,
    input.files,
  );
  const installed = await installLocalPlugin({ path: sourceRoot, storageRoot });
  const record = installed.installed[0];
  assert.ok(record, "local install must produce an install record");
  return {
    dataPath: getPluginDataDir(storageRoot, record.id),
    home: await tempDir("picode-command-home-"),
    installPath: record.installPath,
    pluginId: record.id,
    record,
    storageRoot,
    workspace: await tempDir("picode-command-workspace-"),
  };
}

function discover(fixture: InstalledFixture, enabled = true): PluginLoadOutcome {
  return discoverNodePluginsSync({
    config: {
      dirs: [],
      enabled: true,
      enabledPlugins: { [fixture.pluginId]: enabled },
      extraKnownMarketplaces: {},
      options: {},
      suppressedBuiltins: [],
    },
    storageRoot: fixture.storageRoot,
    workingDirectory: fixture.workspace,
  });
}

/** 走真实授权写入路径（本机导入来源 + 安装摘要核对），不手写授权文件。 */
async function grantCommand(fixture: InstalledFixture) {
  return await grantPluginCapabilities({
    capabilities: ["command"],
    storageRoot: fixture.storageRoot,
    target: {
      officialMarketplace: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
      record: fixture.record,
      rootPath: fixture.installPath,
    },
  });
}

async function ownedCommands(
  fixture: InstalledFixture,
  outcome: PluginLoadOutcome,
): Promise<{ diagnostics: CustomCommandDiagnostic[]; names: string[] }> {
  const adapter = createNodeCustomCommandAdapter({
    extraResolvedRoots: outcome.commandRoots,
    homeDirectory: fixture.home,
  });
  const loaded = await adapter.discoverCommands({ workingDirectory: fixture.workspace });
  return {
    diagnostics: loaded.diagnostics,
    names: loaded.commands.map((command) => command.name),
  };
}

function contributionRoot(outcome: PluginLoadOutcome): string | undefined {
  return outcome.commandRoots.find((root) => root.path.endsWith(CONTRIBUTION_DIR))?.path;
}

describe("declarative command contributions", () => {
  it("stays inert without the command grant and leaves legacy command surfaces untouched", async () => {
    const fixture = await installFixture({
      files: { "commands/legacy-dir.md": "---\ndescription: Legacy dir command\n---\nDo it.\n" },
      manifest: {
        commands: { legacy: { content: "Legacy manifest command." } },
        contributions: { entries: [COMMAND_ENTRY], schemaVersion: 1 },
        name: "declarative-commands",
        version: "1.0.0",
      },
    });

    const outcome = discover(fixture);
    assert.equal(contributionRoot(outcome), undefined);
    assert.equal(existsSync(join(fixture.dataPath, CONTRIBUTION_DIR)), false);
    // 顶层 manifest.commands 与 commands/ 目录的命令行为不变。
    assert.deepEqual((await ownedCommands(fixture, outcome)).names, ["legacy", "legacy-dir"]);

    // 宿主已就绪：安装审查把 command 列为可授权能力，不再算未支持能力。
    const review = await reviewPluginInstallTree({
      canAuthorize: true,
      pluginId: fixture.pluginId,
      rootPath: fixture.installPath,
    });
    assert.deepEqual(review.capabilities, ["command"]);
    assert.equal(review.unsupportedCapabilities, undefined);
  });

  it("materializes into the existing generated markdown root once the command is granted", async () => {
    const fixture = await installFixture({
      manifest: {
        contributions: { entries: [COMMAND_ENTRY], schemaVersion: 1 },
        name: "declarative-commands",
        version: "1.0.0",
      },
    });
    const granted = await grantCommand(fixture);
    assert.deepEqual(granted.record.capabilities, ["command"]);
    assert.equal(granted.record.epoch, 1);

    const outcome = discover(fixture);
    const root = contributionRoot(outcome);
    assert.ok(root, "granted command contributions must register a command root");
    assert.equal(
      await readFile(join(root, "review-pr.md"), "utf8"),
      "---\ndescription: Review PR\n---\n\nReview the pull request and list blocking issues.",
    );

    await writeFile(join(root, "old-install.md"), "Retired declaration.", "utf8");
    assert.deepEqual((await ownedCommands(fixture, outcome)).names, ["review-pr"]);
    // 插件库存的 command 类型只反映真正登记的命令根。
    assert.equal(outcome.plugins[0]?.commandRootCount, 1);
    const adapter = createNodeCustomCommandAdapter({
      extraResolvedRoots: outcome.commandRoots,
      homeDirectory: fixture.home,
    });
    const loaded = await adapter.loadCommand({
      name: "review-pr",
      workingDirectory: fixture.workspace,
    });
    assert.equal(loaded.metadata.description, "Review PR");
    assert.equal(loaded.content, COMMAND_ENTRY.prompt);
  });

  it("prefers the entry description over its title in the generated frontmatter", async () => {
    const fixture = await installFixture({
      manifest: {
        contributions: {
          entries: [{ ...COMMAND_ENTRY, description: "Reviews a PR" }],
          schemaVersion: 1,
        },
        name: "declarative-commands",
        version: "1.0.0",
      },
    });
    await grantCommand(fixture);
    const root = contributionRoot(discover(fixture));
    assert.ok(root);
    assert.match(
      await readFile(join(root, "review-pr.md"), "utf8"),
      /^---\ndescription: Reviews a PR\n/u,
    );
  });

  it("stops dispensing the command after revocation without a reload", async () => {
    const fixture = await installFixture({
      manifest: {
        contributions: { entries: [COMMAND_ENTRY], schemaVersion: 1 },
        name: "declarative-commands",
        version: "1.0.0",
      },
    });
    await grantCommand(fixture);
    assert.deepEqual((await ownedCommands(fixture, discover(fixture))).names, ["review-pr"]);

    const revoked = await revokePluginCapabilities({
      capabilities: ["command"],
      pluginId: fixture.pluginId,
      storageRoot: fixture.storageRoot,
    });
    // 撤销只改 kind 集合并递增 epoch，命令链路每次发现都重读，因此不需要重载。
    assert.equal(revoked.record?.epoch, 2);
    assert.deepEqual(revoked.record?.capabilities, []);
    assert.deepEqual(
      readPluginCapabilityGrants(fixture.storageRoot).plugins[fixture.pluginId]?.capabilities,
      [],
    );

    const outcome = discover(fixture);
    assert.equal(contributionRoot(outcome), undefined);
    assert.deepEqual((await ownedCommands(fixture, outcome)).names, []);

    // 重新授权在同一份内容上从空集恢复，epoch 继续前进，命令重新可用。
    const regranted = await grantCommand(fixture);
    assert.equal(regranted.record.epoch, 3);
    assert.deepEqual(regranted.record.capabilities, ["command"]);
    assert.deepEqual((await ownedCommands(fixture, discover(fixture))).names, ["review-pr"]);
  });

  it("does not serve commands when the installed content changed after the grant", async () => {
    const fixture = await installFixture({
      manifest: {
        contributions: { entries: [COMMAND_ENTRY], schemaVersion: 1 },
        name: "declarative-commands",
        version: "1.0.0",
      },
    });
    await grantCommand(fixture);
    assert.ok(contributionRoot(discover(fixture)));

    await writeFile(join(fixture.installPath, "tampered.txt"), "changed after approval", "utf8");

    const outcome = discover(fixture);
    assert.equal(contributionRoot(outcome), undefined);
    assert.deepEqual((await ownedCommands(fixture, outcome)).names, []);
    // 之前生成的文件留在插件 data 目录，但不在 commandRoots 里，因此不是可用命令。
    assert.equal(existsSync(join(fixture.dataPath, CONTRIBUTION_DIR, "review-pr.md")), true);
  });

  it("keeps the command inert while the plugin is disabled", async () => {
    const fixture = await installFixture({
      manifest: {
        contributions: { entries: [COMMAND_ENTRY], schemaVersion: 1 },
        name: "declarative-commands",
        version: "1.0.0",
      },
    });
    await grantCommand(fixture);

    const outcome = discover(fixture, false);
    assert.equal(outcome.plugins[0]?.enabled, false);
    assert.equal(contributionRoot(outcome), undefined);
    assert.deepEqual((await ownedCommands(fixture, outcome)).names, []);

    // 重新启用不需要重新授权：授权绑定的是安装内容，不是启用状态。
    assert.deepEqual((await ownedCommands(fixture, discover(fixture))).names, ["review-pr"]);
  });

  it("normalizes ids, rejects non-command names and keeps the first of two colliding entries", async () => {
    const fixture = await installFixture({
      manifest: {
        contributions: {
          entries: [
            { id: "Review-PR", kind: "command", prompt: "First review", title: "Review" },
            { id: "dup", kind: "command", prompt: "First dup", title: "Dup" },
            { id: "Dup", kind: "command", prompt: "Second dup", title: "Dup again" },
            { id: "bad.name", kind: "command", prompt: "Never written", title: "Bad" },
          ],
          schemaVersion: 1,
        },
        name: "declarative-commands",
        version: "1.0.0",
      },
    });
    await grantCommand(fixture);

    const outcome = discover(fixture);
    const root = contributionRoot(outcome);
    assert.ok(root);
    assert.deepEqual((await ownedCommands(fixture, outcome)).names, ["dup", "review-pr"]);
    assert.match(await readFile(join(root, "dup.md"), "utf8"), /First dup/u);
    assert.equal(existsSync(join(root, "bad.name.md")), false);
    const issues = outcome.diagnostics.filter((entry) =>
      entry.code.startsWith("plugin_contribution_"),
    );
    assert.deepEqual(
      issues.map((entry) => entry.code),
      ["plugin_contribution_duplicate_id", "plugin_contribution_invalid"],
    );
    // 诊断指向具体条目，且不阻断其它条目。
    assert.match(issues[0]?.message ?? "", /"Dup"/u);
    assert.match(issues[1]?.message ?? "", /"bad\.name"/u);
  });

  it("does not leave an empty generated directory when every entry is rejected", async () => {
    const fixture = await installFixture({
      manifest: {
        contributions: {
          entries: [{ id: "not.a.command", kind: "command", prompt: "Never", title: "Never" }],
          schemaVersion: 1,
        },
        name: "declarative-commands",
        version: "1.0.0",
      },
    });
    await grantCommand(fixture);

    const outcome = discover(fixture);
    assert.equal(contributionRoot(outcome), undefined);
    assert.equal(existsSync(join(fixture.dataPath, CONTRIBUTION_DIR)), false);
    assert.deepEqual(
      outcome.diagnostics.map((entry) => entry.code),
      ["plugin_contribution_invalid"],
    );
  });

  it("does not turn prompt contributions into commands", async () => {
    const fixture = await installFixture({
      manifest: {
        contributions: {
          entries: [
            COMMAND_ENTRY,
            { id: "brief", kind: "prompt", prompt: "Be brief", title: "Brief" },
          ],
          schemaVersion: 1,
        },
        name: "declarative-commands",
        version: "1.0.0",
      },
    });
    await grantCommand(fixture);
    const outcome = discover(fixture);
    assert.deepEqual((await ownedCommands(fixture, outcome)).names, ["review-pr"]);
    const root = contributionRoot(outcome);
    assert.ok(root);
    assert.equal(existsSync(join(root, "brief.md")), false);
  });

  it("keeps declared directories and top-level manifest commands ahead on name collisions", async () => {
    const fixture = await installFixture({
      files: { "commands/shared.md": "---\ndescription: From commands dir\n---\nDir body.\n" },
      manifest: {
        commands: {
          "manifest-only": { content: "Manifest body." },
          shared: { content: "Manifest shared body." },
        },
        contributions: {
          entries: [
            { id: "shared", kind: "command", prompt: "Contribution shared", title: "Shared" },
            { id: "manifest-only", kind: "command", prompt: "Contribution only", title: "Only" },
            { id: "declared-only", kind: "command", prompt: "Declared body", title: "Declared" },
          ],
          schemaVersion: 1,
        },
        name: "declarative-commands",
        version: "1.0.0",
      },
    });
    await grantCommand(fixture);

    const outcome = discover(fixture);
    const owned = await ownedCommands(fixture, outcome);
    // 声明式条目只补名字：既有来源的命令优先级不变。
    assert.deepEqual(owned.names, ["declared-only", "manifest-only", "shared"]);
    assert.deepEqual(
      owned.diagnostics
        .filter((entry) => entry.code === "custom_command_duplicate_name")
        .map((entry) => entry.commandName)
        .sort(),
      ["manifest-only", "shared", "shared"],
    );

    const adapter = createNodeCustomCommandAdapter({
      extraResolvedRoots: outcome.commandRoots,
      homeDirectory: fixture.home,
    });
    assert.equal(
      (await adapter.loadCommand({ name: "shared", workingDirectory: fixture.workspace })).content,
      "Dir body.",
    );
    assert.equal(
      (
        await adapter.loadCommand({
          name: "manifest-only",
          workingDirectory: fixture.workspace,
        })
      ).content,
      "Manifest body.",
    );
    assert.equal(
      (
        await adapter.loadCommand({
          name: "declared-only",
          workingDirectory: fixture.workspace,
        })
      ).content,
      "Declared body",
    );
  });
});
