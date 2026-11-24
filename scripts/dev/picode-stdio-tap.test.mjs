import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const marker = "oauth-sensitive-fixture";

test(
  "the stdio tap forwards authorization traffic but omits it from saved traces",
  { timeout: 10_000 },
  async (t) => {
    const base = process.platform === "win32" ? "D:/tmp" : tmpdir();
    await mkdir(base, { recursive: true });
    const directory = await mkdtemp(join(base, "picode-auth-tap-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const emit = `process.stdin.resume(); process.stdin.on('end', () => {
    for (const x of [{id:1,result:${JSON.stringify(marker)}},{method:'pi/providerAuth/event',params:${JSON.stringify(marker)}},{id:2,result:'ordinary-result'}]) process.stdout.write(JSON.stringify(x) + '\\n');
  });`;
    const child = spawn(
      process.execPath,
      [
        "scripts/dev/picode-stdio-tap.mjs",
        "--workspace-key",
        "fixture",
        "--log-dir",
        directory,
        "--",
        process.execPath,
        "-e",
        emit,
      ],
      { signal: t.signal },
    );
    let stdout = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    const closed = new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    });
    child.stdin.end(
      `${JSON.stringify({ id: 1, method: "pi/providerAuth", params: { answer: marker } })}\n{ "answer": "${marker}"\n`,
    );
    assert.equal(await closed, 0, stderr);
    assert.match(stdout, new RegExp(marker));
    const [subdir] = await readdir(directory);
    const tracePath = (await readFile(join(directory, subdir, "latest.txt"), "utf8")).trim();
    const trace = await readFile(tracePath, "utf8");
    assert.doesNotMatch(trace, new RegExp(marker));
    assert.match(trace, /ordinary-result/);
    assert.equal(trace.match(/"redacted":true/g)?.length, 4);
  },
);
