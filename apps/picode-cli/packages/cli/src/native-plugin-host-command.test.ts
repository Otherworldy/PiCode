import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { ZCODE_NATIVE_PLUGIN_HOST_COMMAND } from "@picode/contracts/plugins";
import type { RunContext } from "@picode/shared-types";
import {
  isNativePluginHostInvocation,
  runNativePluginHostCommand,
} from "./native-plugin-host-command.js";

async function withRoot(run: (root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "picode-native-plugin-host-"));
  try {
    await run(root);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
}

test("the native host command waits for main and never starts the CUA MCP launcher", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "picode-native-plugin-host-"));
  t.after(() => rm(root, { force: true, recursive: true }));
  const entry = join(root, "entry.mjs");
  const stdout = new PassThrough();
  let text = "";
  stdout.setEncoding("utf8").on("data", (chunk: string) => {
    text += chunk;
  });
  const context = { stdout } as unknown as RunContext;
  const originalArgv = process.argv;
  assert.equal(isNativePluginHostInvocation([ZCODE_NATIVE_PLUGIN_HOST_COMMAND, entry]), true);
  assert.equal(isNativePluginHostInvocation(["__zcode-plugin-host", entry]), false);
  await writeFile(
    entry,
    `
    import assert from "node:assert/strict";
    import { pathToFileURL } from "node:url";
    let ran = false;
    export async function main() {
      assert.equal(ran, false);
      ran = true;
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(process.argv[1], ${JSON.stringify(entry)});
    }
    if (import.meta.url === pathToFileURL(process.argv[1]).href) {
      throw new Error("entry incorrectly launched during import");
    }
  `,
  );
  assert.equal(await runNativePluginHostCommand(context, [entry]), 0);
  assert.equal(text, "");
  assert.equal(process.argv, originalArgv);

  const broken = join(root, "broken.mjs");
  await writeFile(broken, "export const main = 1;");
  assert.equal(await runNativePluginHostCommand(context, [broken]), 1);
  assert.deepEqual(JSON.parse(text), {
    type: "error",
    message: "Native plugin entry does not export main()",
  });
  assert.equal(process.argv, originalArgv);
});

test("the native host command rejects a missing entry and bad usage", async () => {
  await withRoot(async (root) => {
    const stdout = new PassThrough();
    let text = "";
    stdout.setEncoding("utf8").on("data", (chunk: string) => {
      text += chunk;
    });
    const context = { stdout } as unknown as RunContext;

    assert.equal(await runNativePluginHostCommand(context, [join(root, "missing.mjs")]), 1);
    assert.equal(await runNativePluginHostCommand(context, []), 1);
    assert.equal(await runNativePluginHostCommand(context, [join(root, "a.mjs"), "extra"]), 1);
    assert.match(text, /type":"error"/);
  });
});
