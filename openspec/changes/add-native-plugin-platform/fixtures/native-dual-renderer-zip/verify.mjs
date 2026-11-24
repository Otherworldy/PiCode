import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { createInterface } from "node:readline";
import { buildNativeDualRendererZip, readFixtureEntries } from "./build.mjs";
import { EXPECTED_UNAVAILABLE, MISSING_PRODUCT_SLICES, selectorsFor } from "./report.mjs";
import {
  PLUGIN_UI_CATALOG,
  validatePluginManifestContributions,
} from "../../../../../apps/picode-cli/packages/plugin-sdk/src/index.ts";
import { installLocalPlugin } from "../../../../../apps/picode-cli/packages/adapters/src/plugins/local-install.ts";
import { reviewPluginInstallTree } from "../../../../../apps/picode-cli/packages/adapters/src/plugins/install-review.ts";

/**
 * Packaging/preflight harness for the single no-MCP dual-renderer ZIP.
 *
 * It intentionally stops at the install boundary:
 * - builds the reproducible ZIP;
 * - stages and runs the real install review (`reviewPluginInstallTree`);
 * - installs the ZIP through the real local-install path (`installLocalPlugin`);
 * - compares staged, installed, and recorded digests and trees;
 * - reports the exact UI selectors and the product slices that are still absent.
 *
 * It does not pretend a capsule, Electron window, or paired Web client mounted
 * anything. Those remain product acceptance work outside this fixture.
 */

const baseDir =
  process.env.PICODE_NATIVE_ACCEPTANCE_DIR ??
  (process.platform === "win32"
    ? "D:/tmp/picode-native-acceptance"
    : join(tmpdir(), "picode-native-acceptance"));
const runRoot = join(baseDir, "dual-renderer");
const archivePath = join(runRoot, "native-dual-renderer-probe-1.1.0.zip");
const stagingPath = join(runRoot, "staged");
const storagePath = join(runRoot, "storage");

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

async function sha256File(path) {
  return sha256(await readFile(path));
}

async function walkFiles(root, base = root) {
  const files = [];
  for (const item of await readdir(root, { withFileTypes: true })) {
    const fullPath = join(root, item.name);
    if (item.isDirectory()) {
      files.push(...(await walkFiles(fullPath, base)));
      continue;
    }
    if (!item.isFile()) {
      throw new Error(`Fixture tree contains a non-file entry: ${fullPath}`);
    }
    files.push(relative(base, fullPath).split("\\").join("/"));
  }
  return files.sort();
}

/**
 * Actual runner wire smoke test: spawn the packaged entry, walk one action and
 * one hostRead, then acknowledge a settings event. This does not touch Host
 * authorization or any UI mount.
 */
async function smokeTestRunner(entryPath) {
  const child = spawn(process.execPath, [entryPath], { stdio: ["pipe", "pipe", "pipe"] });
  const frames = [];
  const stderr = [];
  child.stderr.on("data", (chunk) => stderr.push(chunk));
  const lines = createInterface({ input: child.stdout });

  await new Promise((resolvePromise, rejectPromise) => {
    const timeout = setTimeout(() => {
      child.kill();
      rejectPromise(new Error("runner smoke timed out"));
    }, 5_000);
    let historySent = false;
    let ackSent = false;

    lines.on("line", (line) => {
      let frame;
      try {
        frame = JSON.parse(line);
      } catch {
        rejectPromise(new Error(`runner wrote a non-JSON line: ${line}`));
        return;
      }
      frames.push(frame);
      if (frame.type === "ready") {
        child.stdin.write(
          JSON.stringify({ type: "call", version: 1, id: "smoke-record", action: "record" }) + "\n",
        );
      } else if (frame.type === "result" && frame.id === "smoke-record") {
        child.stdin.write(
          JSON.stringify({
            type: "call",
            version: 1,
            id: "smoke-history",
            action: "read-history",
            hostRead: true,
          }) + "\n",
        );
      } else if (frame.type === "hostRead") {
        child.stdin.write(
          JSON.stringify({
            type: "hostReadResult",
            version: 1,
            id: frame.id,
            sequence: 1,
            status: "ok",
            output: { kind: "page", entries: [{ text: "a" }, { text: "b" }], totalEntries: 2 },
          }) + "\n",
        );
      } else if (frame.type === "result" && frame.id === "smoke-history") {
        historySent = true;
        child.stdin.write(
          JSON.stringify({
            type: "hostSettingsEvent",
            version: 1,
            id: "event:smoke",
            sequence: 1,
            payload: { revision: 7 },
          }) + "\n",
        );
      } else if (frame.type === "hostSettingsEventAck") {
        ackSent = true;
        child.stdin.write(JSON.stringify({ type: "shutdown", version: 1 }) + "\n");
      }
    });

    child.on("error", rejectPromise);
    child.on("exit", (code) => {
      clearTimeout(timeout);
      if (code !== 0) {
        rejectPromise(new Error(`runner exited ${code}: ${stderr.join("")}`));
      } else if (!historySent || !ackSent) {
        rejectPromise(new Error("runner smoke did not reach the settings ACK"));
      } else {
        resolvePromise();
      }
    });
  });
  lines.close();

  const types = frames.map((frame) => frame.type);
  assert.equal(types[0], "ready");
  assert.equal(frames[0].hostSettingsEvents, true);
  assert.ok(types.includes("hostRead"), "runner did not request the bounded history read");
  assert.ok(
    types.includes("hostSettingsEventAck"),
    "runner did not acknowledge the settings event",
  );
  const history = frames.find((frame) => frame.type === "result" && frame.id === "smoke-history");
  assert.equal(history.output.count, 2);
  return { frames: types, history: history.output };
}

async function stageEntries(entries) {
  for (const entry of entries) {
    const target = join(stagingPath, entry.path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, entry.content);
  }
}

function actionsOf(contribution) {
  return new Map(contribution.actions.map((action) => [action.id, action]));
}

async function main() {
  await rm(runRoot, { force: true, recursive: true });
  await mkdir(runRoot, { recursive: true });

  const { entries, manifest } = await readFixtureEntries();
  const built = await buildNativeDualRendererZip({ archivePath });
  assert.equal(built.sha256, await sha256File(archivePath), "ZIP bytes changed while writing");
  assert.deepEqual(
    built.entries,
    entries.map((entry) => entry.path),
    "archive entry order must match the deterministic source order",
  );

  const pluginId = `${manifest.name}@picode-local`;
  await stageEntries(entries);

  // Real install review: same parser and digest path the installer uses before commit.
  const stagedReview = await reviewPluginInstallTree({
    canAuthorize: true,
    pluginId,
    rootPath: stagingPath,
  });
  assert.equal(stagedReview.pluginId, pluginId);
  assert.equal(stagedReview.canAuthorize, true);

  const result = await installLocalPlugin({
    path: archivePath,
    storageRoot: storagePath,
  });
  assert.equal(result.installed.length, 1, "single ZIP must install exactly one plugin");
  const record = result.installed[0];
  assert.ok(record, "install record missing");
  assert.equal(record.id, pluginId);
  assert.equal(record.name, manifest.name);
  assert.equal(record.version, manifest.version);
  assert.equal(record.marketplace, "picode-local");
  assert.equal(record.source.kind, "zip");
  assert.equal(record.source.source, "local");
  assert.ok(record.installPath, "install path missing");
  assert.equal((await stat(record.installPath)).isDirectory(), true);

  const stagedFiles = await walkFiles(stagingPath);
  const installedFiles = await walkFiles(record.installPath);
  assert.deepEqual(installedFiles, stagedFiles, "ZIP extraction changed the fixture tree");
  for (const file of stagedFiles) {
    assert.equal(
      await sha256File(join(stagingPath, file)),
      await sha256File(join(record.installPath, file)),
      `installed file differs from staged fixture: ${file}`,
    );
  }

  const installedReview = await reviewPluginInstallTree({
    canAuthorize: true,
    pluginId,
    rootPath: record.installPath,
  });
  assert.equal(
    installedReview.installDigest,
    stagedReview.installDigest,
    "staged and installed trees must share one digest",
  );
  assert.equal(
    record.source.installDigest,
    installedReview.installDigest,
    "install record digest must match the reviewed installed tree",
  );

  const installedManifest = JSON.parse(
    await readFile(join(record.installPath, ".picode-plugin/plugin.json"), "utf8"),
  );
  assert.deepEqual(installedManifest, manifest, "installed manifest changed");

  assert.equal(
    Object.hasOwn(installedManifest, "mcpServers"),
    false,
    "fixture must not declare MCP servers",
  );
  assert.equal(
    installedFiles.some((file) => file === ".mcp.json" || file.endsWith("/.mcp.json")),
    false,
    "fixture must not carry an .mcp.json",
  );

  const validation = validatePluginManifestContributions(installedManifest);
  assert.deepEqual(validation.issues, [], "author SDK rejected the fixture manifest");
  assert.equal(validation.contributions.length, 6, "expected six UI contributions");

  const uiContributions = validation.contributions.filter(
    (contribution) => contribution.kind === "ui",
  );
  const bySlot = new Map(uiContributions.map((contribution) => [contribution.slot, contribution]));
  assert.deepEqual([...bySlot.keys()].sort(), [
    "app.page",
    "project.row",
    "session.capsule.body",
    "session.capsule.entry",
    "session.panel",
    "settings.section",
  ]);

  const sessionPanel = bySlot.get("session.panel");
  const capsuleEntry = bySlot.get("session.capsule.entry");
  const capsuleBody = bySlot.get("session.capsule.body");
  const projectRow = bySlot.get("project.row");
  const settingsSection = bySlot.get("settings.section");
  const page = bySlot.get("app.page");
  assert.ok(sessionPanel && capsuleEntry && capsuleBody && projectRow && settingsSection && page);

  // 胶囊入口 → 正文用两个不同的贡献 ID 显式绑定：注册表按插件拒绝重复贡献 ID，
  // 入口不能拿自己的 ID 当正文目标（见 docs/specs/picode-native-plugin-session-capsule.md）。
  assert.notEqual(capsuleEntry.id, capsuleBody.id);
  assert.equal(capsuleEntry.bodyContributionId, capsuleBody.id);
  assert.equal(capsuleBody.bodyContributionId, undefined);
  assert.equal(capsuleEntry.scope, "session");
  assert.equal(capsuleEntry.primary.renderer, "native");
  assert.equal(capsuleEntry.runner, undefined);
  assert.deepEqual([...capsuleEntry.capabilities], ["session.panel.view"]);
  assert.deepEqual(actionsOf(capsuleEntry), new Map());
  assert.equal(capsuleBody.scope, "session");
  assert.equal(capsuleBody.primary.renderer, "native");
  assert.equal(capsuleBody.runner, "ui/main.mjs");
  assert.deepEqual([...capsuleBody.capabilities].sort(), [
    "session.panel.run",
    "session.panel.view",
  ]);
  assert.deepEqual([...actionsOf(capsuleBody).keys()], ["record"]);
  assert.deepEqual(actionsOf(capsuleBody).get("record").requires, ["session.panel.run"]);
  // 对照产品验收后启用的扩展点，保持夹具与公开目录一致。
  for (const capsuleSlot of ["session.capsule.entry", "session.capsule.body"]) {
    const catalogSlot = PLUGIN_UI_CATALOG.slots.find((slot) => slot.id === capsuleSlot);
    assert.ok(catalogSlot, `SDK catalog dropped slot: ${capsuleSlot}`);
    assert.equal(catalogSlot.supported, true, `SDK catalog must expose ${capsuleSlot}`);
  }

  assert.equal(sessionPanel.scope, "session");
  assert.equal(sessionPanel.primary.renderer, "native");
  assert.equal(sessionPanel.runner, "ui/main.mjs");
  const sessionActions = actionsOf(sessionPanel);
  assert.deepEqual([...sessionActions.keys()].sort(), ["read-history", "record"]);
  assert.deepEqual(sessionActions.get("record").requires, ["session.panel.run"]);
  assert.deepEqual(sessionActions.get("read-history").requires, [
    "session.panel.run",
    "session.read",
  ]);
  assert.deepEqual([...sessionPanel.capabilities].sort(), [
    "session.panel.run",
    "session.panel.view",
    "session.read",
  ]);

  assert.equal(projectRow.scope, "workspace");
  assert.equal(projectRow.primary.renderer, "native");
  assert.equal(projectRow.runner, "ui/main.mjs");
  const projectActions = actionsOf(projectRow);
  assert.deepEqual([...projectActions.keys()], ["read-projects"]);
  assert.deepEqual(projectActions.get("read-projects").requires, [
    "workspace.section.run",
    "projects.read",
  ]);
  assert.deepEqual([...projectRow.capabilities].sort(), [
    "projects.read",
    "workspace.section.run",
    "workspace.section.view",
  ]);

  assert.equal(settingsSection.scope, "app");
  assert.equal(settingsSection.primary.renderer, "native");
  assert.equal(settingsSection.runner, "ui/main.mjs");
  const settingsActions = actionsOf(settingsSection);
  assert.deepEqual([...settingsActions.keys()].sort(), ["read-preferences", "save-preferences"]);
  assert.deepEqual(settingsActions.get("read-preferences").requires, [
    "settings.section.run",
    "app.settings.read",
  ]);
  assert.deepEqual(settingsActions.get("save-preferences").requires, ["app.settings.write"]);
  assert.deepEqual(settingsSection.subscriptions, ["app.settings.changed"]);
  assert.deepEqual([...settingsSection.capabilities].sort(), [
    "app.settings.read",
    "app.settings.write",
    "settings.section.run",
    "settings.section.view",
  ]);

  assert.equal(page.scope, "app");
  assert.equal(page.primary.renderer, "page");
  assert.equal(page.primary.page.entry, "ui/index.html");
  assert.deepEqual([...page.capabilities].sort(), ["app.client.read", "app.settings.read"]);
  assert.deepEqual(page.subscriptions, ["app.settings.changed"]);

  assert.equal(installedManifest.userConfig.region.type, "string");
  assert.equal(installedManifest.userConfig.region.default, "default-region");
  assert.equal(installedManifest.userConfig.token.sensitive, true);
  for (const requiredFile of ["ui/index.html", "ui/main.mjs", "ui/page.css", "ui/page.js"]) {
    assert.ok(installedFiles.includes(requiredFile), `missing packaged file: ${requiredFile}`);
  }

  const reviewById = new Map(
    (installedReview.uiCapabilities ?? []).map((capability) => [capability.id, capability]),
  );
  const declaredCapabilityIds = new Set(
    uiContributions.flatMap((contribution) => contribution.capabilities),
  );
  assert.equal(
    reviewById.size,
    declaredCapabilityIds.size,
    "install review returned an unexpected capability set",
  );
  for (const capabilityId of declaredCapabilityIds) {
    const reviewed = reviewById.get(capabilityId);
    assert.ok(reviewed, `install review dropped capability: ${capabilityId}`);
    const catalog = PLUGIN_UI_CATALOG.capabilities.find(
      (capability) => capability.id === capabilityId,
    );
    assert.ok(catalog, `SDK catalog dropped capability: ${capabilityId}`);
    assert.equal(
      reviewed.available,
      catalog.supported,
      `install review disagrees with SDK catalog for ${capabilityId}`,
    );
  }
  const unavailable = [...declaredCapabilityIds]
    .filter((capabilityId) => !reviewById.get(capabilityId)?.available)
    .sort();
  assert.deepEqual(
    unavailable,
    EXPECTED_UNAVAILABLE,
    "declared capability availability changed; update the fixture report before claiming availability",
  );

  const runnerSmoke = await smokeTestRunner(join(record.installPath, "ui/main.mjs"));

  const report = {
    archivePath: built.archivePath,
    archiveSha256: built.sha256,
    pluginId,
    installPath: record.installPath,
    installDigest: installedReview.installDigest,
    review: {
      capabilities: installedReview.capabilities,
      uiCapabilities: installedReview.uiCapabilities,
    },
    entries: installedFiles,
    noMcp: true,
    capsuleBinding: {
      bodyContributionId: capsuleEntry.bodyContributionId,
      catalogSupported: true,
      entryContributionId: capsuleEntry.id,
    },
    userConfig: Object.keys(installedManifest.userConfig),
    capabilityAvailability: Object.fromEntries(
      [...declaredCapabilityIds].sort().map((id) => [id, reviewById.get(id)?.available === true]),
    ),
    unavailableCapabilities: unavailable,
    runnerSmoke,
    selectors: selectorsFor(pluginId),
    missingProductSlices: MISSING_PRODUCT_SLICES,
    note: "Packaging/preflight plus a direct runner wire smoke. No Electron or paired Web surface was mounted by this harness.",
  };
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}

main().catch((error) => {
  process.stderr.write(
    `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
  );
  process.exitCode = 1;
});
