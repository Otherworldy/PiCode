import assert from "node:assert/strict";
import fs from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { bindGoalContext } from "./goal-context.js";
import { piCoding } from "./pi-sdk.js";
import type { AgentSession } from "@earendil-works/pi-coding-agent";

async function fixture(t: TestContext) {
  const root = process.platform === "win32" ? "D:/tmp" : tmpdir();
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(join(root, "picode-goal-flush-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const manager = piCoding().SessionManager.create(dir, dir);
  manager.appendModelChange("test", "model");
  const context = bindGoalContext({ sessionManager: manager, agent: {} } as AgentSession);
  return { manager, context, file: manager.getSessionFile()! };
}

for (const boundary of ["write", "close"] as const) {
  // 首次创建已成功才发生 IO 异常；必须清理半份文件，不能让显式重试永久 EEXIST。
  test(`first Goal flush retries after a ${boundary} failure on its newly created file`, async (t) => {
    const f = await fixture(t);
    const failure = Object.assign(new Error(`Goal flush ${boundary} failed`), { code: "EIO" });
    if (boundary === "write") {
      const write = fs.writeFileSync;
      let writes = 0;
      t.mock.method(fs, "writeFileSync", (...args: Parameters<typeof write>) => {
        if (++writes === 2) throw failure;
        return write(...args);
      });
    } else {
      const close = fs.closeSync;
      t.mock.method(fs, "closeSync", (fd: number) => {
        close(fd);
        throw failure;
      });
    }
    syncBuiltinESMExports();
    try {
      await assert.rejects(f.context.persist("No active session goal"), { code: "EIO" });
    } finally {
      t.mock.restoreAll();
      syncBuiltinESMExports();
    }
    await f.context.persist("No active session goal");
    const entries = (await readFile(f.file, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.equal(entries.filter((entry) => entry.type === "session").length, 1);
    assert.equal(entries.filter((entry) => entry.type === "message").length, 0);
    assert.equal(entries.filter((entry) => entry.type === "model_change").length, 1);
    const reopened = piCoding().SessionManager.open(f.file);
    const state = reopened
      .getBranch()
      .findLast((entry) => entry.type === "custom" && entry.customType === "goal-state");
    assert.equal(state?.type, "custom");
    assert.deepEqual(state?.type === "custom" ? state.data : undefined, {
      content: "No active session goal",
    });
  });
}

test("first Goal flush preserves a preexisting file when exclusive creation fails", async (t) => {
  const f = await fixture(t);
  const existing = "preexisting file must survive\n";
  await writeFile(f.file, existing);
  await assert.rejects(f.context.persist("No active session goal"), { code: "EEXIST" });
  assert.equal(await readFile(f.file, "utf8"), existing);
  await rm(f.file);
  await f.context.persist("No active session goal");
  assert.match(await readFile(f.file, "utf8"), /No active session goal/);
});
