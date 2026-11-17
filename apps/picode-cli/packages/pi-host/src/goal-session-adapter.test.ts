import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { createSdkSessionFactory } from "./session-factory.js";
import type { ZCodeModelStreamPort } from "./model-delegate.js";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test(
  "real SDK Goal adapter: hidden native continuation, isolated verification and abort",
  { timeout: 30_000 },
  async () => {
    await mkdir("D:/tmp", { recursive: true });
    const dir = await mkdtemp("D:/tmp/pi-goal-adapter-");
    const turn = deferred();
    const verifying = deferred();
    const requests: Parameters<ZCodeModelStreamPort["stream"]>[0][] = [];
    let mode: "turn" | "verify" | "abort" | "error" = "turn";
    const factory = createSdkSessionFactory({
      agentDir: join(dir, "agent"),
      defaultSelection: { providerId: "isolated", modelId: "first" },
      stream: async function* (input) {
        requests.push(input);
        if (mode === "turn") await turn.promise;
        if (mode === "abort") {
          verifying.resolve();
          await new Promise<void>((resolve) => {
            if (input.signal?.aborted) resolve();
            else input.signal?.addEventListener("abort", () => resolve(), { once: true });
          });
        }
        if (mode === "error") {
          yield { type: "error", error: "verification failed" };
          return;
        }
        yield { type: "text", text: mode === "turn" ? "turn completed" : "verified" };
        yield { type: "done" };
      },
    });
    const session = await factory({
      sessionId: "goal-adapter",
      cwd: dir,
      sessionFile: join(dir, "session.jsonl"),
      loadExtensions: false,
      checkPermission: async () => "allow",
    });
    try {
      let starts = 0;
      session.subscribe((event) => {
        if (event.type === "agent_start") starts++;
      });
      await session.goalContext!("canonical goal context");
      assert.equal(starts, 0);
      await session.goalContinue!("hidden continuation");
      assert.equal(starts, 1);
      let completed = false;
      const completion = session.waitTurn!().then(() => {
        completed = true;
      });
      await Promise.resolve();
      assert.equal(completed, false);
      await assert.rejects(session.goalContinue!("busy continuation"), /idle/);
      turn.resolve();
      await completion;
      const entries = (await readFile(session.sessionFile!, "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      assert.equal(
        entries.filter((entry) => entry.type === "message" && entry.message.role === "user").length,
        0,
      );
      const state = entries.find(
        (entry) => entry.type === "custom" && entry.customType === "goal-state",
      );
      assert.equal(state?.data.content, "canonical goal context");
      for (const customType of ["goal-continuation"]) {
        const entry = entries.find(
          (item) => item.type === "custom_message" && item.customType === customType,
        );
        assert.ok(entry, `persisted ${customType}`);
        assert.equal(entry.display, false);
      }
      mode = "verify";
      await session.setModel!("isolated-current", "second");
      const before = await readFile(session.sessionFile!, "utf8");
      assert.equal(
        await session.goalVerify!({
          prompt: "verify goal",
          system: "verifier system",
          signal: new AbortController().signal,
        }),
        "verified",
      );
      const request = requests.at(-1)!;
      assert.equal(request.providerId, "isolated-current");
      assert.equal(request.modelId, "second");
      assert.deepEqual(request.tools, []);
      const serialized = JSON.stringify(request.messages);
      for (const text of [
        "verifier system",
        "verify goal",
        "canonical goal context",
        "hidden continuation",
        "turn completed",
      ]) {
        assert.ok(serialized.includes(text), text);
      }
      assert.equal(await readFile(session.sessionFile!, "utf8"), before);
      const cancelled = new AbortController();
      cancelled.abort();
      const count = requests.length;
      await assert.rejects(
        session.goalVerify!({ prompt: "cancel", system: "verify", signal: cancelled.signal }),
        { name: "AbortError" },
      );
      assert.equal(requests.length, count);
      mode = "abort";
      const controller = new AbortController();
      const pending = session.goalVerify!({
        prompt: "cancel in flight",
        system: "verify",
        signal: controller.signal,
      });
      await verifying.promise;
      assert.equal(requests.at(-1)!.signal, controller.signal);
      controller.abort();
      await assert.rejects(pending, { name: "AbortError" });
      mode = "error";
      await assert.rejects(
        session.goalVerify!({
          prompt: "fail",
          system: "verify",
          signal: new AbortController().signal,
        }),
        /verification failed/,
      );
    } finally {
      turn.resolve();
      await session.dispose();
      await rm(dir, { recursive: true, force: true });
    }
  },
);
