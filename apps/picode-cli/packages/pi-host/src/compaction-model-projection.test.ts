import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import {
  conversationDeltaSchema,
  conversationSnapshotSchema,
  type SessionUsageState,
} from "@picode/shared/picode-protocol-v4";
import { FakePiSession } from "./fake-session.js";
import { HostSessionRegistry } from "./session-registry.js";
import { PiToV4Projector } from "./projector.js";

const follow: NonNullable<SessionUsageState["compactionModel"]> = {
  providerId: "chat",
  modelId: "main",
  source: "session",
};
const configured: NonNullable<SessionUsageState["compactionModel"]> = {
  providerId: "summary",
  modelId: "small/fast",
  source: "configured",
};

test("compact model publishes independently of unchanged context usage and round-trips wire schemas", () => {
  const projector = new PiToV4Projector("compact-model", "epoch");
  projector.setContextUsage(200, 8000);
  assert.equal(projector.setCompactionModel(follow).length, 1);
  assert.equal(projector.setCompactionModel({ ...follow }).length, 0);
  const updates = projector.setCompactionModel(configured);
  assert.equal(updates.length, 1);
  for (const delta of updates) conversationDeltaSchema.parse(delta);
  projector.setContextUsage(210, 8000);
  assert.deepEqual(projector.getSnapshot().usage.compactionModel, configured);
  const snapshot = conversationSnapshotSchema.parse(projector.getSnapshot());
  assert.deepEqual(snapshot.usage.compactionModel, configured);
  assert.equal(projector.setCompactionModel(undefined).length, 1);
  assert.equal(projector.getSnapshot().usage.compactionModel, undefined);
  assert.equal(
    conversationSnapshotSchema.parse(projector.getSnapshot()).usage.compactionModel,
    undefined,
  );
});

for (const profile of ["continuous", "replayable"] as const) {
  test(
    `${profile}: idle live compact model changes reach the same Host snapshot and deltas`,
    { timeout: 10_000 },
    async (t) => {
      const base = process.platform === "win32" ? "D:/tmp" : tmpdir();
      await mkdir(base, { recursive: true });
      const dir = await mkdtemp(join(base, "picode-compact-model-projection-"));
      let choice = follow;
      const fake = new FakePiSession("compact-model");
      Object.assign(fake, {
        contextUsage: () => ({ used: 200, max: 8000, breakdown: [] }),
        compactionModel: () => choice,
      });
      const registry = new HostSessionRegistry({
        profile,
        storageRoot: dir,
        loadExtensions: false,
        createSession: async () => fake,
        readTitleSummarySettings: async () => ({ enabled: false }),
      });
      const hosted = await registry.create({ workspacePath: dir });
      t.after(async () => {
        await hosted.dispose();
        await rm(dir, { recursive: true, force: true });
      });
      const batches: unknown[] = [];
      hosted.onDeltas((deltas) => batches.push(...deltas));
      assert.deepEqual(hosted.projector.getSnapshot().usage.compactionModel, follow);
      choice = configured;
      fake.emit({ type: "context_usage_changed" });
      assert.deepEqual(hosted.projector.getSnapshot().usage.compactionModel, configured);
      assert.ok(
        batches.some((item) => {
          const delta = conversationDeltaSchema.parse(item);
          return (
            delta.op === "state.updated" &&
            delta.patch.usage?.compactionModel?.modelId === "small/fast"
          );
        }),
      );
      choice = follow;
      fake.emit({ type: "context_usage_changed" });
      assert.deepEqual(hosted.projector.getSnapshot().usage.compactionModel, follow);
    },
  );
}
