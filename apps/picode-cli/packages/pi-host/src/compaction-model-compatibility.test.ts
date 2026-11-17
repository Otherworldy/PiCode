import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { AgentSession, ModelRuntime } from "@earendil-works/pi-coding-agent";
import { bindCompactionModel } from "./compaction-model.js";
import { writeCompactionModelSettings } from "./compaction-model-settings.js";
import { ensurePiSdk, piCoding } from "./pi-sdk.js";
import { mutatePiCatalog } from "./session-factory.js";

test(
  "unsupported SDK preserves native sessions even with a saved compact model",
  { timeout: 10_000 },
  async (t) => {
    const base = process.platform === "win32" ? "D:/tmp" : tmpdir();
    await mkdir(base, { recursive: true });
    const dir = await mkdtemp(join(base, "picode-compact-compatibility-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    await writeCompactionModelSettings(dir, { provider: "summary", model: "small" }, () => true);
    let calls = 0;
    const nativeCompact = async () => {
      calls++;
    };
    const session = {
      model: { provider: "chat", id: "main" },
      compact: nativeCompact,
    } as unknown as AgentSession;
    const runtime = {
      getModel: () => {
        throw new Error("Unsupported SDK must not resolve an independent model");
      },
    } as unknown as ModelRuntime;
    const binding = await bindCompactionModel(session, runtime, dir);
    try {
      assert.deepEqual(binding.current(), {
        providerId: "chat",
        modelId: "main",
        source: "session",
      });
      assert.equal(session.compact, nativeCompact);
      await session.compact();
      assert.equal(calls, 1);
      assert.equal(Reflect.has(session, "_runDefaultCompaction"), false);
    } finally {
      binding.dispose();
    }
    assert.equal(Reflect.has(session, "_runDefaultCompaction"), false);
  },
);

test(
  "unsupported SDK rejects enabling an independent compact model before opening user settings",
  { timeout: 10_000 },
  async (t) => {
    await ensurePiSdk();
    const prototype = piCoding().AgentSession.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(prototype, "_runDefaultCompaction");
    assert.ok(descriptor);
    Object.defineProperty(prototype, "_runDefaultCompaction", { ...descriptor, value: undefined });
    t.after(() => Object.defineProperty(prototype, "_runDefaultCompaction", descriptor));
    await assert.rejects(
      mutatePiCatalog({
        action: "setDefault",
        compactionProvider: "summary",
        compactionModel: "small",
      }),
      /does not support.*compaction/i,
    );
  },
);
