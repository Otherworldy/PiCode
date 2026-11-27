import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Logger } from "@picode/contracts";
import {
  NativePluginModelCompleteError,
  NativePluginModelCompletionGate,
} from "./native-plugin-model-complete.js";

function createTestLogger() {
  const infos: Array<{ message: string; meta?: Record<string, unknown> }> = [];
  const logger = {
    child: () => logger,
    debug: () => undefined,
    error: () => undefined,
    info: (message: string, meta?: Record<string, unknown>) => {
      infos.push({ message, meta });
    },
    warn: () => undefined,
  } as unknown as Logger;
  return { infos, logger };
}

describe("governed plugin background model completion", () => {
  it("completes authorized request and logs body-free audit metadata", async () => {
    const { infos, logger } = createTestLogger();
    const gate = new NativePluginModelCompletionGate({
      completePrompt: async ({ providerId, modelId }) => `reply:${providerId}/${modelId}`,
      logger,
    });

    const result = await gate.execute({
      authorize: () => undefined,
      pluginId: "demo@local",
      request: {
        modelId: "glm-4.5-air",
        prompt: "SENSITIVE PROMPT BODY",
        providerId: "glm",
        system: "SENSITIVE SYSTEM",
      },
      workspaceKey: "/repo-a",
    });

    assert.deepEqual(result, {
      modelId: "glm-4.5-air",
      providerId: "glm",
      text: "reply:glm/glm-4.5-air",
    });
    assert.equal(infos.length, 1);
    const serialized = JSON.stringify(infos[0]);
    assert.equal(serialized.includes("SENSITIVE"), false);
    assert.equal(serialized.includes("reply:"), false);
    assert.equal(infos[0]?.meta?.outcome, "ok");
  });

  it("denies unauthorized requests without calling the model runtime", async () => {
    let calls = 0;
    const gate = new NativePluginModelCompletionGate({
      completePrompt: async () => {
        calls += 1;
        return "should-not-run";
      },
    });

    await assert.rejects(
      gate.execute({
        authorize: () => {
          throw new Error("not granted");
        },
        pluginId: "demo@local",
        request: { modelId: "m", prompt: "hi", providerId: "p" },
        workspaceKey: "/repo-a",
      }),
      (err: unknown) => err instanceof NativePluginModelCompleteError && err.code === "capability_denied",
    );
    assert.equal(calls, 0);
  });

  it("enforces concurrency=1 per (plugin, workspace), rate limit, and prompt byte cap", async () => {
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const gate = new NativePluginModelCompletionGate({
      completePrompt: async () => {
        await firstGate;
        return "done";
      },
      maxPromptBytes: 64,
      maxRequestsPerWindow: 2,
    });

    const p1 = gate.execute({
      authorize: () => undefined,
      pluginId: "demo@local",
      request: { modelId: "m", prompt: "one", providerId: "p" },
      workspaceKey: "/repo-a",
    });

    // Second concurrent call in the same workspace is rejected immediately
    await assert.rejects(
      gate.execute({
        authorize: () => undefined,
        pluginId: "demo@local",
        request: { modelId: "m", prompt: "two", providerId: "p" },
        workspaceKey: "/repo-a",
      }),
      (err: unknown) => err instanceof NativePluginModelCompleteError && err.code === "concurrency_limit",
    );

    releaseFirst();
    assert.equal((await p1).text, "done");

    // Second serial call succeeds; third exceeds maxRequestsPerWindow=2
    await gate.execute({
      authorize: () => undefined,
      pluginId: "demo@local",
      request: { modelId: "m", prompt: "two", providerId: "p" },
      workspaceKey: "/repo-a",
    });
    await assert.rejects(
      gate.execute({
        authorize: () => undefined,
        pluginId: "demo@local",
        request: { modelId: "m", prompt: "three", providerId: "p" },
        workspaceKey: "/repo-a",
      }),
      (err: unknown) => err instanceof NativePluginModelCompleteError && err.code === "rate_limited",
    );

    // Oversized prompt is rejected
    await assert.rejects(
      gate.execute({
        authorize: () => undefined,
        pluginId: "demo@local",
        request: { modelId: "m", prompt: "x".repeat(100), providerId: "p" },
        workspaceKey: "/repo-b",
      }),
      (err: unknown) => err instanceof NativePluginModelCompleteError && err.code === "prompt_too_large",
    );
  });

  it("aborts in-flight stream on revocation/detach and refuses late delivery if revoked mid-flight", async () => {
    let abortedObserved = false;
    const gate = new NativePluginModelCompletionGate({
      completePrompt: ({ signal }) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener("abort", () => {
            abortedObserved = true;
            reject(new Error("aborted"));
          });
        }),
    });

    const inflight = gate.execute({
      attachmentId: "att-1",
      authorize: () => undefined,
      pluginId: "demo@local",
      request: { modelId: "m", prompt: "long", providerId: "p" },
      workspaceKey: "/repo-a",
    });

    await new Promise((r) => setTimeout(r, 10));
    gate.abortPlugin("demo@local");
    await assert.rejects(
      inflight,
      (err: unknown) => err instanceof NativePluginModelCompleteError && err.code === "aborted",
    );
    assert.equal(abortedObserved, true);

    // Post-completion authorization check rejects late delivery if grant was revoked before return
    let granted = true;
    const gate2 = new NativePluginModelCompletionGate({
      completePrompt: async () => {
        granted = false;
        return "late-result";
      },
    });
    await assert.rejects(
      gate2.execute({
        authorize: () => {
          if (!granted) throw new Error("revoked");
        },
        pluginId: "demo@local",
        request: { modelId: "m", prompt: "short", providerId: "p" },
        workspaceKey: "/repo-a",
      }),
      (err: unknown) => err instanceof NativePluginModelCompleteError && err.code === "capability_denied",
    );
  });
});
