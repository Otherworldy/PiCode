import assert from "node:assert/strict";
import { mkdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildNativeSessionContentZip, readFixtureEntries } from "./build.mjs";
import {
  ACTIONS,
  ENTRY_CAPABILITIES,
  EXPECTED_UNAVAILABLE,
  SESSION_CONTENT_CAPABILITIES,
  selectorsFor,
} from "./report.mjs";
import {
  HISTORY_REQUEST,
  RECEIPT_FIELD_NAMES,
  SENTINEL,
  attachmentChunkRequest,
  attachmentMetadataOutput,
  chunkReceipt,
  historyPage,
  metadataReceipt,
  respondHappy,
  toolInputReceipt,
  toolInputOutput,
  toolMetadataReceipt,
  toolMetadataOutput,
  toolResultReceipt,
} from "./host-frames.mjs";
import {
  assertReceiptShape,
  assertNoFixtureContent,
  readReceipts,
  runPass,
  sha256File,
  stageEntries,
  walkFiles,
} from "./harness.mjs";
import {
  PLUGIN_UI_CATALOG,
  validatePluginManifestContributions,
} from "../../../../../apps/picode-cli/packages/plugin-sdk/src/index.ts";
import { installLocalPlugin } from "../../../../../apps/picode-cli/packages/adapters/src/plugins/local-install.ts";
import { reviewPluginInstallTree } from "../../../../../apps/picode-cli/packages/adapters/src/plugins/install-review.ts";

/**
 * 会话内容夹具的打包／安装／线协议验证。
 *
 * 刻意停在安装与 runner 线协议边界：
 * - 构建可复现 ZIP，并用真实安装审查与本地安装路径装入隔离 storage；
 * - 比较 staging、安装树与安装记录的摘要，确认 ZIP 没有改写内容；
 * - 断言清单的四个手势动作、六条读授权与目录投影；
 * - 直接启动已安装的 `ui/main.mjs`，用脚本化 Host 帧冒烟六种内容读取，以及越限／撤权回执；
 * - 断言 runner 回执与结果帧只有状态、布尔、计数与长度，没有 ID、正文、引用或字节。
 *
  * 产品回执记录见 session-content-acceptance.md。
 */

const baseDir =
  process.env.PICODE_NATIVE_ACCEPTANCE_DIR ??
  (process.platform === "win32"
    ? "D:/tmp/picode-native-acceptance"
    : join(tmpdir(), "picode-native-acceptance"));
const runRoot = join(baseDir, "session-content");
const archivePath = join(runRoot, "native-session-content-probe-1.1.0.zip");
const stagingPath = join(runRoot, "staged");
const storagePath = join(runRoot, "storage");
const receiptsPath = join(runRoot, "receipts.jsonl");
const negativeReceiptsPath = join(runRoot, "receipts-negative.jsonl");

const EXPECTED_HAPPY_SEQUENCE = {
  "inspect-attachments": [
    HISTORY_REQUEST,
    [
      "session.attachments.metadata",
      { kind: "attachment-metadata", messageId: SENTINEL.userMessageId },
    ],
  ],
  "preview-attachment": [
    HISTORY_REQUEST,
    [
      "session.attachments.metadata",
      { kind: "attachment-metadata", messageId: SENTINEL.userMessageId },
    ],
    attachmentChunkRequest("session.attachments.preview"),
  ],
  "read-attachment-bytes": [
    HISTORY_REQUEST,
    [
      "session.attachments.metadata",
      { kind: "attachment-metadata", messageId: SENTINEL.userMessageId },
    ],
    attachmentChunkRequest("session.attachments.bytes"),
  ],
  "inspect-tools": [
    HISTORY_REQUEST,
    ["session.tools.metadata", { kind: "tool-metadata", messageId: SENTINEL.assistantMessageId }],
    ["session.tools.input", { kind: "tool-input", toolCallId: SENTINEL.toolCallId }],
    ["session.tools.result", { kind: "tool-result", toolCallId: SENTINEL.toolCallId }],
  ],
};

const EXPECTED_HAPPY_READS = {
  "inspect-attachments": [metadataReceipt()],
  "preview-attachment": [metadataReceipt(), chunkReceipt("attachment-preview")],
  "read-attachment-bytes": [metadataReceipt(), chunkReceipt("attachment-bytes")],
  "inspect-tools": [toolMetadataReceipt(), toolInputReceipt(), toolResultReceipt()],
};

async function main() {
  await rm(runRoot, { force: true, recursive: true });
  await mkdir(runRoot, { recursive: true });

  const { entries, manifest } = await readFixtureEntries();
  const built = await buildNativeSessionContentZip({ archivePath });
  assert.equal(built.sha256, await sha256File(archivePath), "ZIP bytes changed while writing");
  assert.deepEqual(
    built.entries,
    entries.map((entry) => entry.path),
    "archive entry order must match the deterministic source order",
  );
  const rebuilt = await buildNativeSessionContentZip({ archivePath: `${archivePath}.again` });
  assert.equal(rebuilt.sha256, built.sha256, "fixture build must be reproducible");
  await rm(`${archivePath}.again`, { force: true });

  const pluginId = `${manifest.name}@picode-local`;
  await stageEntries(stagingPath, entries);

  // 真实安装审查：与安装器提交前使用同一个解析与摘要路径。
  const stagedReview = await reviewPluginInstallTree({
    canAuthorize: true,
    pluginId,
    rootPath: stagingPath,
  });
  assert.equal(stagedReview.pluginId, pluginId);
  assert.equal(stagedReview.canAuthorize, true);

  const result = await installLocalPlugin({ path: archivePath, storageRoot: storagePath });
  assert.equal(result.installed.length, 1, "single ZIP must install exactly one plugin");
  const record = result.installed[0];
  assert.ok(record, "install record missing");
  assert.equal(record.id, pluginId);
  assert.equal(record.version, manifest.version);
  assert.equal(record.source.kind, "zip");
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
  assert.equal(record.source.installDigest, installedReview.installDigest);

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
  assert.equal(validation.contributions.length, 1, "fixture must declare one native contribution");
  const contribution = validation.contributions[0];
  assert.equal(contribution.kind, "ui");
  assert.equal(contribution.slot, "session.panel");
  assert.equal(contribution.scope, "session");
  assert.equal(contribution.primary.renderer, "native");
  assert.equal(contribution.runner, "ui/main.mjs");
  assert.deepEqual(
    [...contribution.capabilities].sort(),
    [...ENTRY_CAPABILITIES].sort(),
    "entry capabilities drifted from the documented set",
  );

  const actions = new Map(contribution.actions.map((action) => [action.id, action]));
  assert.deepEqual([...actions.keys()].sort(), ACTIONS.map((action) => action.id).sort());
  for (const expected of ACTIONS) {
    const action = actions.get(expected.id);
    assert.ok(action, `action missing: ${expected.id}`);
    assert.equal(action.access, "write", `${expected.id} must declare access: write`);
    assert.equal(action.gesture, true, `${expected.id} must only run on a real gesture`);
    assert.deepEqual(
      action.requires,
      expected.requires,
      `${expected.id} requires drifted from the documented set`,
    );
  }
  const buttons = manifest.contributions.entries[0].view.items
    .filter((item) => item.type === "button")
    .map((item) => item.action);
  assert.deepEqual(
    buttons,
    ACTIONS.map((action) => action.id),
    "view buttons must map to the four actions",
  );

  const declaredCapabilityIds = new Set(contribution.capabilities);
  const reviewById = new Map(
    (installedReview.uiCapabilities ?? []).map((capability) => [capability.id, capability]),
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
    .filter((capabilityId) => reviewById.get(capabilityId)?.available !== true)
    .sort();
  assert.deepEqual(
    unavailable,
    EXPECTED_UNAVAILABLE,
    "declared capability availability changed; update report.mjs together with product acceptance",
  );
  for (const capabilityId of SESSION_CONTENT_CAPABILITIES) {
    const catalog = PLUGIN_UI_CATALOG.capabilities.find(
      (capability) => capability.id === capabilityId,
    );
    assert.ok(catalog, `SDK catalog dropped ${capabilityId}`);
    assert.equal(catalog.scope, "session");
    assert.equal(catalog.access, "read");
    assert.equal(
      catalog.supported,
      true,
      `${capabilityId} must be available in the catalog`,
    );
  }

  const entryPath = join(record.installPath, "ui/main.mjs");
  const happy = await runPass({
    entryPath,
    plan: ACTIONS.map((action) => ({ ...action, respond: respondHappy })),
    receipts: receiptsPath,
  });

  const byAction = new Map();
  for (const request of happy.requests) {
    const list = byAction.get(request.action) ?? [];
    list.push([request.capability, request.input]);
    byAction.set(request.action, list);
  }
  for (const action of ACTIONS) {
    assert.deepEqual(
      byAction.get(action.id) ?? [],
      EXPECTED_HAPPY_SEQUENCE[action.id],
      `${action.id} did not read the declared capabilities with bounded selectors`,
    );
  }
  const requestedContent = new Set(
    happy.requests
      .map((request) => request.capability)
      .filter((capability) => capability !== "session.read"),
  );
  assert.deepEqual(
    [...requestedContent].sort(),
    [...SESSION_CONTENT_CAPABILITIES].sort(),
    "runner did not smoke all six content reads",
  );
  for (const action of ACTIONS) {
    assert.deepEqual(
      happy.results.get(action.id),
      { reads: EXPECTED_HAPPY_READS[action.id] },
      `${action.id} recorded unexpected fields`,
    );
  }
  const happyReceipts = await readReceipts(receiptsPath);
  assert.equal(
    happyReceipts.length,
    Object.values(EXPECTED_HAPPY_READS).flat().length,
    "runner receipt count drifted from the recorded reads",
  );
  for (const receipt of happyReceipts) assertReceiptShape(receipt, "happy receipt");
  assertNoFixtureContent(
    { receipts: happyReceipts, results: [...happy.results.values()] },
    "happy frames",
  );

  const negativePlan = [
    {
      ...ACTIONS[0],
      // 元数据仍然可读，只用布尔值说明超出读取上限：不下载任何字节。
      respond: (capability) =>
        capability === "session.read"
          ? { status: "ok", output: historyPage() }
          : {
              status: "ok",
              output: attachmentMetadataOutput({ exceedsReadLimit: true, previewAvailable: false }),
            },
    },
    {
      ...ACTIONS[1],
      respond: (capability) => {
        if (capability === "session.read") return { status: "ok", output: historyPage() };
        if (capability === "session.attachments.metadata") {
          return { status: "ok", output: attachmentMetadataOutput() };
        }
        // 撤权后旧引用被拒：不交付预览分片。
        return { status: "denied" };
      },
    },
    {
      ...ACTIONS[3],
      respond: (capability) => {
        if (capability === "session.read") return { status: "ok", output: historyPage() };
        if (capability === "session.tools.metadata") {
          return { status: "ok", output: toolMetadataOutput() };
        }
        if (capability === "session.tools.input") {
          return { status: "ok", output: toolInputOutput({ truncated: true }) };
        }
        // 结果超出读取上限：Host 只回有界不可用。
        return { status: "unavailable" };
      },
    },
  ];
  const negative = await runPass({ entryPath, plan: negativePlan, receipts: negativeReceiptsPath });
  assert.deepEqual(negative.results.get("inspect-attachments"), {
    reads: [metadataReceipt({ overLimit: true })],
  });
  assert.deepEqual(negative.results.get("preview-attachment"), {
    reads: [metadataReceipt(), chunkReceipt("attachment-preview", "denied")],
  });
  assert.deepEqual(negative.results.get("inspect-tools"), {
    reads: [
      toolMetadataReceipt(),
      toolInputReceipt({ truncated: true }),
      toolResultReceipt("unavailable"),
    ],
  });
  const negativeReceipts = await readReceipts(negativeReceiptsPath);
  for (const receipt of negativeReceipts) assertReceiptShape(receipt, "negative receipt");
  assertNoFixtureContent(
    { receipts: negativeReceipts, results: [...negative.results.values()] },
    "negative frames",
  );

  const report = {
    actions: ACTIONS.map((action) => ({
      id: action.id,
      reads: action.reads,
      requires: action.requires,
      title: action.title,
    })),
    archivePath: built.archivePath,
    archiveSha256: built.sha256,
    capabilityAvailability: Object.fromEntries(
      [...declaredCapabilityIds].sort().map((id) => [id, reviewById.get(id)?.available === true]),
    ),
    entries: installedFiles,
    installDigest: installedReview.installDigest,
    installPath: record.installPath,
    noMcp: true,
    pluginId,
    runnerSmoke: {
      boundedReceiptFields: [...RECEIPT_FIELD_NAMES],
      contentReads: [...requestedContent].sort(),
      passes: 2,
      receipts: { happy: happyReceipts.length, negative: negativeReceipts.length },
    },
    selectors: selectorsFor(pluginId),
    unavailableCapabilities: unavailable,
    note: "打包、安装前置与 runner 线协议验证。产品结果见 session-content-acceptance.md。",
  };
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}

main().catch((error) => {
  process.stderr.write(
    `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
  );
  process.exitCode = 1;
});
