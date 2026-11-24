import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const fixture = fileURLToPath(new URL("./", import.meta.url));
const archive = process.argv[2];
assert(archive, "Pass the path to the built ZIP");
const { validatePluginManifestContributions, parsePluginUiRunnerHostFrame, parsePluginUiRunnerChildFrame } =
  await import(pathToFileURL(resolve("apps/picode-cli/packages/plugin-sdk/src/index.ts")).href);
const work = await mkdtemp(join(dirname(resolve(archive)), "verify-selection-"));

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: "utf8", timeout: 10_000, ...options });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

try {
  const reproduced = join(work, "reproduced.zip");
  run("python", [join(fixture, "build.py"), reproduced]);
  assert.deepEqual(await readFile(archive), await readFile(reproduced));
  run("python", ["-m", "zipfile", "-e", archive, work]);
  const manifest = JSON.parse(await readFile(join(work, ".picode-plugin", "plugin.json"), "utf8"));
  assert.equal(manifest.mcpServers, undefined);
  const { contributions, issues } = validatePluginManifestContributions(manifest);
  assert.deepEqual(issues, []);
  assert.equal(contributions.length, 1);
  const [panel] = contributions;
  assert.equal(panel.slot, "session.panel");
  assert.equal(panel.primary.renderer, "native");
  const { view } = panel.primary;
  assert.equal(view.type, "button");
  assert.equal(view.action, panel.actions[0].id);
  assert.equal(panel.actions[0].access, "write");
  assert.equal(panel.actions[0].gesture, true);
  assert.deepEqual(panel.actions[0].requires, ["session.panel.run", "session.selection.read"]);

  const call = { type: "call", version: 1, id: "selection-check", action: view.action };
  const read = {
    type: "hostRead", version: 1, id: call.id, sequence: 1,
    capability: "session.selection.read", input: {},
  };
  const ready = { type: "ready", version: 1 };
  const result = { type: "result", version: 1, id: call.id };
  const readResult = { type: "hostReadResult", version: 1, id: call.id, sequence: 1, status: "ok" };
  const shutdown = { type: "shutdown", version: 1 };
  const runner = pathToFileURL(join(work, panel.runner)).href;
  const launch = `process.argv[1] = "__zcode-native-plugin-host";
    const runner = await import(${JSON.stringify(runner)});
    await runner.main(process.argv[2]);`;
  const selection = {
    kind: "selection",
    sessionId: "synthetic-session",
    delivery: { messageId: "synthetic-input", createdAt: 1 },
    selections: [{ messageId: "synthetic-assistant", role: "assistant", text: "PiCode selection fixture amber 7319", truncated: false }],
    excludedCount: 0,
  };

  async function verify(name, frames, emitted, receipt) {
    const receiptPath = join(work, `${name}.json`);
    const input = [...frames, shutdown].map((frame) => {
      assert.ok(parsePluginUiRunnerHostFrame(frame).frame);
      return JSON.stringify(frame);
    }).join("\n") + "\n";
    const stdout = run(process.execPath, ["--input-type=module", "-e", launch, "runner", receiptPath], { input });
    const output = stdout.trim().split("\n").map((line) => {
      const frame = JSON.parse(line);
      assert.ok(parsePluginUiRunnerChildFrame(frame).frame);
      return frame;
    });
    assert.deepEqual(output, [ready, ...emitted]);
    if (receipt) {
      assert.deepEqual(JSON.parse(await readFile(receiptPath, "utf8")), receipt);
    } else {
      await assert.rejects(readFile(receiptPath), { code: "ENOENT" });
    }
  }

  const invoke = { ...call, hostRead: true };
  await verify("idle", [], [], null);
  await verify("empty", [invoke, { ...readResult, output: { kind: "empty" } }], [read, result],
    { status: "ok", kind: "empty", count: 0, roleMatch: false, textMatches: false });
  await verify("match", [invoke, { ...readResult, output: selection }], [read, result],
    { status: "ok", kind: "selection", count: 1, roleMatch: true, textMatches: true });
  const other = { ...selection, selections: [{ ...selection.selections[0], role: "user", text: "different synthetic text" }] };
  await verify("mismatch", [invoke, { ...readResult, output: other }], [read, result],
    { status: "ok", kind: "selection", count: 1, roleMatch: false, textMatches: false });
  await verify("denied", [invoke, { ...readResult, status: "denied" }], [read, result],
    { status: "denied", kind: null, count: 0, roleMatch: false, textMatches: false });
  await verify("unavailable", [call], [result],
    { status: "unavailable", kind: null, count: 0, roleMatch: false, textMatches: false });
  await verify("cancelled", [invoke, { type: "cancel", version: 1, id: call.id }, { ...readResult, output: selection }], [read], null);
  console.log("ZIP reproduction, SDK manifest and runner frame validation, and 7 receipt scenarios passed.");
} finally {
  await rm(work, { force: true, recursive: true });
}
