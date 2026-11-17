import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { applyConversationDeltas } from "@picode/shared/picode-protocol-v4";
import { PiToV4Projector } from "./projector.js";
import {
  COMPACTION_MODEL_FILE,
  notifyCompactionModelCatalogChanged,
  readCompactionModelSettings,
  subscribeCompactionModelSettings,
  writeCompactionModelSettings,
} from "./compaction-model-settings.js";

async function fixture(t: test.TestContext) {
  const tempRoot = process.platform === "win32" ? "D:/tmp" : tmpdir();
  await mkdir(tempRoot, { recursive: true });
  const dir = await mkdtemp(join(tempRoot, "compaction-settings-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

const exists = (provider: string, model: string) => provider === "local" && model === "org/compact";
const choice = { provider: "local", model: "org/compact" };

test(
  "compact settings: missing file, cold read, slash model ID and clear",
  { timeout: 10_000 },
  async (t) => {
    const dir = await fixture(t);
    assert.deepEqual(await readCompactionModelSettings(dir), {});
    await writeCompactionModelSettings(
      dir,
      { provider: " local ", model: " org/compact " },
      exists,
    );
    assert.deepEqual(await readCompactionModelSettings(dir), choice);
    assert.deepEqual(JSON.parse(await readFile(join(dir, COMPACTION_MODEL_FILE), "utf8")), choice);
    await writeCompactionModelSettings(dir, { provider: " ", model: "" }, () => {
      throw new Error("clear must not resolve a model");
    });
    assert.deepEqual(await readCompactionModelSettings(dir), {});
  },
);

test(
  "compact settings: incomplete or missing model rejects without changing persisted choice or notifying",
  { timeout: 10_000 },
  async (t) => {
    const dir = await fixture(t);
    await writeCompactionModelSettings(dir, choice, exists);
    const before = await readFile(join(dir, COMPACTION_MODEL_FILE), "utf8");
    let notifications = 0;
    const stop = subscribeCompactionModelSettings(dir, () => notifications++);
    t.after(stop);
    for (const input of [
      { provider: "local", model: "" },
      { provider: "", model: "org/compact" },
      { provider: "local", model: "removed" },
    ]) {
      await assert.rejects(
        writeCompactionModelSettings(dir, input, exists),
        /together|not available/,
      );
      assert.equal(await readFile(join(dir, COMPACTION_MODEL_FILE), "utf8"), before);
    }
    assert.equal(notifications, 0);
  },
);

test(
  "compact settings: failed filesystem save sends no accepted change",
  { timeout: 10_000 },
  async (t) => {
    const dir = await fixture(t);
    await writeCompactionModelSettings(dir, choice, exists);
    const file = join(dir, COMPACTION_MODEL_FILE);
    const backup = join(dir, "saved.json");
    const before = await readFile(file, "utf8");
    let notifications = 0;
    const stop = subscribeCompactionModelSettings(dir, () => notifications++);
    t.after(stop);
    await rename(file, backup);
    await mkdir(file);
    try {
      await assert.rejects(writeCompactionModelSettings(dir, { provider: "", model: "" }, exists));
      assert.equal(notifications, 0);
      assert.equal(await readFile(backup, "utf8"), before);
    } finally {
      await rm(file, { recursive: true });
      await rename(backup, file);
    }
    assert.deepEqual(await readCompactionModelSettings(dir), choice);
  },
);

test(
  "compact settings: live notifications are scoped to resolved agentDir and unsubscribe",
  { timeout: 10_000 },
  async (t) => {
    const dir = await fixture(t);
    const a = join(dir, "a");
    const b = join(dir, "b");
    const changes: unknown[] = [];
    const other: unknown[] = [];
    const stop = subscribeCompactionModelSettings(join(a, "nested", ".."), (value) =>
      changes.push(value),
    );
    const stopOther = subscribeCompactionModelSettings(b, (value) => other.push(value));
    t.after(stop);
    t.after(stopOther);
    await writeCompactionModelSettings(a, choice, exists);
    assert.deepEqual(changes, [choice]);
    assert.deepEqual(other, []);
    await notifyCompactionModelCatalogChanged(b);
    assert.deepEqual(other, [{}]);
    assert.deepEqual(changes, [choice]);
    await notifyCompactionModelCatalogChanged(a);
    assert.deepEqual(changes, [choice, choice]);
    stop();
    await writeCompactionModelSettings(a, { provider: "", model: "" }, exists);
    assert.equal(changes.length, 2);
  },
);

for (const profile of ["continuous", "replayable"] as const) {
  test(
    `compact projection: ${profile} publishes model-only root usage changes`,
    { timeout: 10_000 },
    () => {
      const projector = new PiToV4Projector("compact-session", "epoch", { profile });
      for (const model of [
        { providerId: "local", modelId: "org/compact", source: "configured" as const },
        { providerId: "local", modelId: "session", source: "session" as const },
        undefined,
      ]) {
        const before = structuredClone(projector.getSnapshot());
        const deltas = projector.setCompactionModel(model);
        assert.ok(deltas.length > 0);
        const replayed = applyConversationDeltas(before, deltas);
        assert.deepEqual(replayed.usage.compactionModel, model);
        assert.deepEqual(replayed.usage, projector.getSnapshot().usage);
        assert.deepEqual(replayed.usage.cumulative, before.usage.cumulative);
        assert.deepEqual(projector.setCompactionModel(model), []);
      }
    },
  );
}
