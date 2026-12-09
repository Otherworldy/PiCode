import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { computePluginInstallDigest } from "./install-digest.js";
import {
  assertPluginInstallReviewClosure,
  PluginInstallReviewMismatchError,
  reviewPluginInstallTree,
} from "./install-review.js";
import { installLocalPlugin, previewLocalPluginInstall } from "./local-install.js";
import {
  installMarketplacePlugin,
  listInstalledPluginRecords,
  previewMarketplacePluginInstall,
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

async function writePluginDir(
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

async function writeMarketplaceDir(
  storageRoot: string,
  id: string,
  manifest: Record<string, unknown>,
): Promise<void> {
  const dir = join(storageRoot, "marketplaces", id);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "marketplace.json"), JSON.stringify(manifest, null, 2), "utf8");
}

const SKILL_CONTRIBUTIONS = {
  schemaVersion: 1,
  entries: [{ id: "demo", kind: "skill", path: "skills/demo" }],
};

describe("local install review", () => {
  it("lists respond and images as separate session grants; ask is not a substitute", async () => {
    const root = await writePluginDir(await tempDir("picode-review-interaction-"), {
      contributions: { schemaVersion: 1, entries: [
        { kind:"toolInteraction", id:"capture", version:1, registeredTool:"review_capture", surfaceId:"form" },
        { kind:"ui", id:"form", version:1, renderer:"page", scope:"session", slot:"session.interaction",
          page:{entry:"form/index.html"}, capabilities:["session.toolInteraction.respond","session.toolInteraction.images"] },
      ] },
    });
    const review = await reviewPluginInstallTree({canAuthorize:true, pluginId:"review@picode-local", rootPath:root});
    assert.ok(!review.capabilities.includes("ask"));
    assert.deepEqual(review.uiCapabilities?.map(({id,scope,available})=>[id,scope,available]), [
      ["session.toolInteraction.respond","session",true], ["session.toolInteraction.images","session",true]]);
  });
  it("previews shaped ui capabilities without advertising unimplemented ones as available", async () => {
    const sourceRoot = await writePluginDir(await tempDir("picode-review-ui-source-"), {
      contributions: {
        entries: [
          {
            capabilities: ["workspace.automations.read", "session.create"],
            id: "panel",
            kind: "ui",
            renderer: "native",
            required: true,
            scope: "workspace",
            slot: "workspace.sidePane.tab",
            version: 1,
            view: { text: "Hello", type: "text" },
          },
        ],
        schemaVersion: 1,
      },
      name: "ui-sample",
      version: "1.0.0",
    });

    const [review] = await previewLocalPluginInstall({ path: sourceRoot });

    // `ui` 不进 kind 级集合；成形状能力单独列出，可用性就是宿主真实情况。
    assert.deepEqual(review?.capabilities, []);
    assert.deepEqual(review?.uiCapabilities, [
      {
        available: true,
        contributionIds: ["panel"],
        id: "workspace.automations.read",
        required: true,
        scope: "workspace",
        version: 1,
      },
      {
        available: false,
        contributionIds: ["panel"],
        id: "session.create",
        required: true,
        scope: "workspace",
        version: 1,
      },
    ]);
  });

  it("previews capabilities and digest without writing any host state", async () => {
    const storageRoot = await tempDir("picode-review-local-storage-");
    const sourceRoot = await writePluginDir(
      await tempDir("picode-review-local-source-"),
      { contributions: SKILL_CONTRIBUTIONS, name: "sample", version: "1.0.0" },
      { "skills/demo/SKILL.md": "# demo\n" },
    );

    const reviews = await previewLocalPluginInstall({ path: sourceRoot });

    assert.equal(reviews.length, 1);
    const review = reviews[0];
    assert.ok(review);
    assert.equal(review.pluginId, "sample@picode-local");
    assert.match(review.installDigest, /^[a-f0-9]{64}$/u);
    assert.deepEqual(review.capabilities, ["skill"]);
    assert.equal(review.canAuthorize, true);
    // 预览不写安装记录、缓存、启用状态或授权。
    assert.equal(existsSync(join(storageRoot, "installed_plugins.json")), false);
    assert.equal(existsSync(join(storageRoot, "cache")), false);
    assert.equal(existsSync(join(storageRoot, "plugin_capability_grants.json")), false);
  });

  it("commits a matching confirmation and binds the installed tree to the reviewed digest", async () => {
    const storageRoot = await tempDir("picode-review-local-commit-");
    const sourceRoot = await writePluginDir(
      await tempDir("picode-review-local-commit-source-"),
      { contributions: SKILL_CONTRIBUTIONS, name: "sample", version: "1.0.0" },
      { "skills/demo/SKILL.md": "# demo\n" },
    );
    const [review] = await previewLocalPluginInstall({ path: sourceRoot });
    assert.ok(review);

    const installed = await installLocalPlugin({
      expectedReview: [review],
      path: sourceRoot,
      storageRoot,
    });

    const record = installed.installed[0];
    assert.ok(record);
    assert.equal(record.id, review.pluginId);
    assert.equal(computePluginInstallDigest(record.installPath), review.installDigest);
  });

  it("rejects the confirmation when the local target changed after preview", async () => {
    const storageRoot = await tempDir("picode-review-local-changed-");
    const sourceRoot = await writePluginDir(
      await tempDir("picode-review-local-changed-source-"),
      { contributions: SKILL_CONTRIBUTIONS, name: "sample", version: "1.0.0" },
      { "skills/demo/SKILL.md": "# demo\n" },
    );
    const [review] = await previewLocalPluginInstall({ path: sourceRoot });
    assert.ok(review);
    await writeFile(join(sourceRoot, "skills", "demo", "SKILL.md"), "# changed\n", "utf8");

    await assert.rejects(
      installLocalPlugin({ expectedReview: [review], path: sourceRoot, storageRoot }),
      (error: unknown) =>
        error instanceof PluginInstallReviewMismatchError &&
        error.code === "plugin_install_review_mismatch",
    );
    assert.deepEqual(listInstalledPluginRecords(storageRoot), []);
  });

  it("rejects a confirmation whose closure no longer matches the package", async () => {
    const storageRoot = await tempDir("picode-review-local-closure-");
    const sourceRoot = await writePluginDir(await tempDir("picode-review-local-closure-source-"), {
      name: "sample",
      version: "1.0.0",
    });
    const [review] = await previewLocalPluginInstall({ path: sourceRoot });
    assert.ok(review);

    await assert.rejects(
      installLocalPlugin({
        expectedReview: [review, { ...review, pluginId: "ghost@picode-local" }],
        path: sourceRoot,
        storageRoot,
      }),
      /Install closure changed since review/u,
    );
    assert.deepEqual(listInstalledPluginRecords(storageRoot), []);
  });
});

describe("marketplace install review", () => {
  it("previews the whole dependency closure without writing any host state", async () => {
    const storageRoot = await tempDir("picode-review-market-storage-");
    const parentSource = await writePluginDir(
      await tempDir("picode-review-market-parent-"),
      {
        contributions: SKILL_CONTRIBUTIONS,
        dependencies: ["dep"],
        name: "parent",
        version: "1.0.0",
      },
      { "skills/demo/SKILL.md": "# parent\n" },
    );
    const depSource = await writePluginDir(await tempDir("picode-review-market-dep-"), {
      name: "dep",
      version: "1.0.0",
    });
    await writeMarketplaceDir(storageRoot, "review-market", {
      name: "review-market",
      plugins: [
        { dependencies: ["dep"], name: "parent", source: parentSource },
        { name: "dep", source: depSource },
      ],
    });

    const reviews = await previewMarketplacePluginInstall({
      marketplace: "review-market",
      name: "parent",
      storageRoot,
    });

    // 依赖先于依赖者；没有能力声明的成员也必须出现。
    assert.deepEqual(
      reviews.map((review) => review.pluginId),
      ["dep@review-market", "parent@review-market"],
    );
    const [dep, parent] = reviews;
    assert.ok(dep && parent);
    assert.deepEqual(dep.capabilities, []);
    assert.deepEqual(parent.capabilities, ["skill"]);
    // 目录来源不满足既有可授权来源策略。
    assert.equal(dep.canAuthorize, false);
    assert.equal(parent.canAuthorize, false);
    assert.equal(existsSync(join(storageRoot, "installed_plugins.json")), false);
    assert.equal(existsSync(join(storageRoot, "cache")), false);
    assert.equal(existsSync(join(storageRoot, "plugin_capability_grants.json")), false);
  });

  it("commits a matching confirmation for the root and its dependencies", async () => {
    const storageRoot = await tempDir("picode-review-market-commit-");
    const parentSource = await writePluginDir(
      await tempDir("picode-review-market-commit-parent-"),
      { dependencies: ["dep"], name: "parent", version: "1.0.0" },
      { "skills/demo/SKILL.md": "# parent\n" },
    );
    const depSource = await writePluginDir(await tempDir("picode-review-market-commit-dep-"), {
      name: "dep",
      version: "1.0.0",
    });
    await writeMarketplaceDir(storageRoot, "review-market", {
      name: "review-market",
      plugins: [
        { dependencies: ["dep"], name: "parent", source: parentSource },
        { name: "dep", source: depSource },
      ],
    });
    const reviews = await previewMarketplacePluginInstall({
      marketplace: "review-market",
      name: "parent",
      storageRoot,
    });

    const installed = await installMarketplacePlugin({
      expectedReview: reviews,
      marketplace: "review-market",
      name: "parent",
      storageRoot,
    });

    assert.deepEqual(installed.closure, ["dep@review-market", "parent@review-market"]);
    assert.equal(installed.installed.length, 2);
    for (const record of installed.installed) {
      const review = reviews.find((item) => item.pluginId === record.id);
      assert.ok(review, `missing review for ${record.id}`);
      assert.equal(computePluginInstallDigest(record.installPath), review.installDigest);
    }
  });

  it("produces the same review digest across separate Git checkouts", async () => {
    const storageRoot = await tempDir("picode-review-git-storage-");
    const source = await writePluginDir(await tempDir("picode-review-git-source-"), {
      name: "sample",
      version: "1.0.0",
    });
    const git = (...args: string[]) => execFileSync("git", args, { cwd: source, stdio: "pipe" });
    git("init", "--quiet");
    git("add", ".");
    git(
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.test",
      "-c",
      "commit.gpgSign=false",
      "commit",
      "-qm",
      "Fixture",
    );
    await writeMarketplaceDir(storageRoot, "review-market", {
      name: "review-market",
      plugins: [{ name: "sample", source: { source: "git", url: source, path: "." } }],
    });
    const input = { marketplace: "review-market", name: "sample", storageRoot };
    const expectedReview = await previewMarketplacePluginInstall(input);
    const { installed } = await installMarketplacePlugin({ ...input, expectedReview });
    const [record] = installed;
    assert.ok(record);
    assert.equal(existsSync(join(record.installPath, ".git")), false);
    assert.equal(computePluginInstallDigest(record.installPath), expectedReview[0]?.installDigest);
  });

  it("synthesizes the candidate manifest for strict:false entries in preview and commit", async () => {
    const storageRoot = await tempDir("picode-review-market-synthetic-");
    const sourceRoot = await tempDir("picode-review-market-synthetic-source-");
    await writeFile(join(sourceRoot, "README.md"), "# synthetic\n", "utf8");
    await writeMarketplaceDir(storageRoot, "review-market", {
      name: "review-market",
      plugins: [
        {
          contributions: SKILL_CONTRIBUTIONS,
          name: "synthetic",
          source: sourceRoot,
          strict: false,
          version: "1.0.0",
        },
      ],
    });

    const [review] = await previewMarketplacePluginInstall({
      marketplace: "review-market",
      name: "synthetic",
      storageRoot,
    });
    assert.ok(review);
    assert.deepEqual(review.capabilities, ["skill"]);

    const installed = await installMarketplacePlugin({
      expectedReview: [review],
      marketplace: "review-market",
      name: "synthetic",
      storageRoot,
    });
    const record = installed.installed[0];
    assert.ok(record);
    assert.equal(computePluginInstallDigest(record.installPath), review.installDigest);
    // 合成清单确实落进安装树，预览算的正是这一份内容。
    const manifest = JSON.parse(
      await readFile(join(record.installPath, ".picode-plugin", "plugin.json"), "utf8"),
    ) as { name?: string };
    assert.equal(manifest.name, "synthetic");
  });

  it("rejects the confirmation when a dependency target changed after preview", async () => {
    const storageRoot = await tempDir("picode-review-market-changed-");
    const parentSource = await writePluginDir(
      await tempDir("picode-review-market-changed-parent-"),
      { dependencies: ["dep"], name: "parent", version: "1.0.0" },
    );
    const depSource = await writePluginDir(
      await tempDir("picode-review-market-changed-dep-"),
      { name: "dep", version: "1.0.0" },
      { "payload.txt": "one\n" },
    );
    await writeMarketplaceDir(storageRoot, "review-market", {
      name: "review-market",
      plugins: [
        { dependencies: ["dep"], name: "parent", source: parentSource },
        { name: "dep", source: depSource },
      ],
    });
    const reviews = await previewMarketplacePluginInstall({
      marketplace: "review-market",
      name: "parent",
      storageRoot,
    });
    await writeFile(join(depSource, "payload.txt"), "two\n", "utf8");

    await assert.rejects(
      installMarketplacePlugin({
        expectedReview: reviews,
        marketplace: "review-market",
        name: "parent",
        storageRoot,
      }),
      (error: unknown) => error instanceof PluginInstallReviewMismatchError,
    );
    assert.deepEqual(listInstalledPluginRecords(storageRoot), []);
  });

  it("rejects closure drift even when every reviewed digest is unchanged", async () => {
    const storageRoot = await tempDir("picode-review-market-drift-");
    const parentSource = await writePluginDir(await tempDir("picode-review-market-drift-parent-"), {
      name: "parent",
      version: "1.0.0",
    });
    await writeMarketplaceDir(storageRoot, "review-market", {
      name: "review-market",
      plugins: [{ name: "parent", source: parentSource }],
    });
    const reviews = await previewMarketplacePluginInstall({
      marketplace: "review-market",
      name: "parent",
      storageRoot,
    });
    assert.equal(reviews.length, 1);

    await assert.rejects(
      installMarketplacePlugin({
        expectedReview: [...reviews, { ...reviews[0]!, pluginId: "extra@review-market" }],
        marketplace: "review-market",
        name: "parent",
        storageRoot,
      }),
      /Install closure changed since review/u,
    );
    assert.deepEqual(listInstalledPluginRecords(storageRoot), []);
    assert.throws(
      () => assertPluginInstallReviewClosure({ expected: reviews, pluginIds: [] }),
      /Install closure changed since review/u,
    );
  });

  it("surfaces normalized pathPrefixes constraints on uiCapabilities in install review", async () => {
    const sourceRoot = await writePluginDir(
      await tempDir("picode-review-path-prefixes-"),
      {
        contributions: {
          entries: [
            {
              capabilities: [
                { id: "workspace.files.read", pathPrefixes: ["./.pi/memory/", ".pi/picode.json"] },
                { id: "workspace.files.write", pathPrefixes: [".pi/memory/"] },
              ],
              id: "memory-pane",
              kind: "ui",
              page: { entry: "ui/index.html" },
              renderer: "page",
              scope: "workspace",
              slot: "workspace.sidePane.tab",
              version: 1,
            },
          ],
          schemaVersion: 1,
        },
        name: "memory",
        version: "1.0.0",
      },
      { "ui/index.html": "<html></html>" },
    );

    const review = await reviewPluginInstallTree({
      canAuthorize: true,
      pluginId: "memory@picode-local",
      rootPath: sourceRoot,
    });
    assert.deepEqual(
      review.uiCapabilities?.map(({ id, pathPrefixes }) => ({ id, pathPrefixes })),
      [
        { id: "workspace.files.read", pathPrefixes: [".pi/memory", ".pi/picode.json"] },
        { id: "workspace.files.write", pathPrefixes: [".pi/memory"] },
      ],
    );
  });
});
