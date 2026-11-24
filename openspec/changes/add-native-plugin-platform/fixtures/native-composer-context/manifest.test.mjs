import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { validatePluginManifestContributions } from "../../../../../apps/picode-cli/packages/plugin-sdk/src/index.ts";

const python = (args) => promisify(execFile)("python", args, { encoding: "utf8", timeout: 10_000 });
const builder = fileURLToPath(new URL("./build.py", import.meta.url));

test("the reproducible ZIP exposes only a local composer context action", async (t) => {
  const tempRoot = process.platform === "win32" ? "D:/tmp" : tmpdir();
  await mkdir(tempRoot, { recursive: true });
  const dir = await mkdtemp(join(tempRoot, "picode-composer-context-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const first = join(dir, "first.zip");
  const second = join(dir, "second.zip");
  await Promise.all([python([builder, first]), python([builder, second])]);
  assert.deepEqual(await readFile(first), await readFile(second));

  const { stdout } = await python([
    "-c",
    `
import sys
from zipfile import ZipFile

with ZipFile(sys.argv[1]) as archive:
    assert archive.namelist() == [".picode-plugin/plugin.json"]
    assert archive.testzip() is None
    sys.stdout.buffer.write(archive.read(".picode-plugin/plugin.json"))
`,
    first,
  ]);
  const manifest = JSON.parse(stdout);
  assert.equal(manifest.name, "native-composer-context-probe");
  assert.equal(manifest.version, "1.0.0");
  assert.equal(Object.hasOwn(manifest, "mcpServers"), false);

  const { contributions, issues } = validatePluginManifestContributions(manifest);
  assert.deepEqual(issues, []);
  assert.equal(contributions.length, 1);
  const [entry] = contributions;
  assert.equal(entry.kind, "ui");
  assert.equal(entry.id, "composer-context");
  assert.equal(entry.slot, "session.composer.toolbar");
  assert.equal(entry.scope, "session");
  assert.equal(entry.runner, undefined);
  assert.deepEqual(entry.capabilities, ["session.panel.view"]);
  assert.deepEqual(entry.actions, [
    { access: "read", gesture: true, id: "add-context", requires: [], title: "添加验收上下文" },
  ]);
  assert.deepEqual(entry.primary, {
    renderer: "native",
    view: {
      action: "add-context",
      adds: "composer-context",
      text: "COMPOSER_CONTEXT_PROBE_45",
      title: "添加验收上下文",
      type: "button",
    },
  });
});
