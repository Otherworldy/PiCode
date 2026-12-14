import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  InMemoryCredentialStore,
  lazyStream,
  type AssistantMessage,
  type AssistantMessageEvent,
} from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { createSdkSessionFactory } from "./session-factory.js";
import { createFastMode } from "./fast-mode.js";

const model = {
  id: "chat",
  name: "Chat",
  api: "openai-completions",
  provider: "custom",
  baseUrl: "https://offline.invalid/v1",
  reasoning: false,
  input: ["text" as const],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 32000,
  maxTokens: 512,
};
const rejection = "Unsupported parameter: 'service_tier'";

test("SDK session retries a rejected priority payload once and isolates sessions sharing a runtime", async (t) => {
  const cwd = await mkdtemp(join(process.platform === "win32" ? "D:/tmp" : tmpdir(), "pi-fast-"));
  const runtime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    allowModelNetwork: false,
  });
  runtime.registerProvider(model.provider, {
    baseUrl: model.baseUrl,
    api: model.api,
    apiKey: "offline",
    models: [model],
  });
  const tiers: unknown[] = [];
  const original = runtime.streamSimple.bind(runtime);
  runtime.streamSimple = (actual, context, options) =>
    original(actual, context, {
      ...options,
      fetch: async (_, init) => {
        tiers.push(JSON.parse(String(init?.body)).service_tier);
        if (tiers.length === 2) {
          return Response.json(
            { error: { message: rejection, param: "service_tier", code: "unsupported_parameter" } },
            { status: 400 },
          );
        }
        const chunk = { choices: [{ index: 0, delta: { content: "ok" }, finish_reason: "stop" }] };
        return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
          headers: { "content-type": "text/event-stream" },
        });
      },
    });
  const factory = createSdkSessionFactory({ agentDir: cwd, modelRuntime: runtime });
  t.after(() => rm(cwd, { recursive: true, force: true, maxRetries: 3 }));
  async function open(sessionId: string, omitHostExtensions = false) {
    const port = await factory({
      cwd,
      sessionId,
      sessionFile: join(cwd, `${sessionId}.jsonl`),
      loadExtensions: false,
      omitHostExtensions,
    });
    t.after(() => port.dispose());
    await port.setModel!(model.provider, model.id);
    return port;
  }
  const first = await open("first");
  const second = await open("second");
  const child = await open("child", true);
  let notified = 0;
  const stop = first.onFastModeRejected!(() => {
    assert.equal(first.isFastModeRejected!(model.provider, model.id), true);
    notified++;
  });
  for (const port of [first, first, first, second, child]) {
    if (tiers.length) port.setFastMode!(true);
    await port.prompt("hello");
    await port.waitTurn!();
  }
  const summary = await second.summarizeAbandonedBranch!({
    entries: [
      {
        type: "message",
        message: { role: "user", content: "earlier branch", timestamp: Date.now() },
      },
    ],
  });
  assert.match(summary.summary ?? "", /ok/);
  stop();
  assert.equal(notified, 1);
  assert.equal(second.isFastModeRejected!(model.provider, model.id), false);
  assert.deepEqual(tiers, [
    undefined,
    "priority",
    undefined,
    undefined,
    "priority",
    undefined,
    undefined,
  ]);
});

function fixture(
  errorMessage?: string,
  output?: "text_start" | "thinking_start" | "toolcall_start",
) {
  const controller = new AbortController();
  const { signal } = controller;
  const payloads: unknown[] = [];
  const partial: AssistantMessage = {
    role: "assistant",
    model: model.id,
    provider: model.provider,
    api: model.api,
    content: [],
    timestamp: Date.now(),
    stopReason: "pending",
    usage: { ...model.cost, totalTokens: 0, cost: { ...model.cost, total: 0 } },
  };
  const streamSimple: ModelRuntime["streamSimple"] = (actual, _, options) =>
    lazyStream(actual, async () =>
      (async function* (): AsyncGenerator<AssistantMessageEvent> {
        payloads.push(await options?.onPayload?.({}, actual));
        yield { type: "start", partial };
        if (output) yield { type: output, contentIndex: 0, partial };
        if (errorMessage)
          yield {
            type: "error",
            reason: "error",
            error: { ...partial, stopReason: "error", errorMessage },
          };
        else yield { type: "done", reason: "stop", message: { ...partial, stopReason: "stop" } };
      })(),
    );
  const { runtime, ports } = createFastMode({ streamSimple } as ModelRuntime, () => ({
    signal,
    sessionId: "primary",
  }));
  ports.setFastMode(true);
  const send = (api = model.api, requestSignal = signal, sessionId = "primary") =>
    runtime.streamSimple(
      { ...model, api },
      { messages: [] },
      {
        signal: requestSignal,
        sessionId,
        onPayload: async () => ({ extension: true, service_tier: "auto" }),
      },
    );
  return { controller, ports, send, payloads };
}

test("Fast snapshots the actual API and preserves hooks, disabled and non-primary requests", async () => {
  const { ports, send, payloads } = fixture();
  for (const api of ["openai-responses", "openai-codex-responses", "openai-completions"])
    await send(api).result();
  await send("anthropic-messages").result();
  await send(model.api, new AbortController().signal).result();
  await send(model.api, undefined, "other").result();
  const pending = send();
  ports.setFastMode(false);
  await pending.result();
  await send().result();
  const fast = { extension: true, service_tier: "priority" };
  const original = { extension: true, service_tier: "auto" };
  assert.deepEqual(payloads, [fast, fast, fast, original, original, original, fast, original]);
});

test("an empty start is not output, fallback drops the tier, forwards the second error and honors unsubscribe", async () => {
  const { ports, send, payloads } = fixture("400: service_tier is not supported for this model");
  let notifications = 0;
  ports.onFastModeRejected(() => notifications++)();
  const stream = send();
  assert.deepEqual(
    (await Array.fromAsync(stream)).map((event) => event.type),
    ["start", "error"],
  );
  assert.equal((await stream.result()).stopReason, "error");
  assert.deepEqual(payloads, [{ extension: true, service_tier: "priority" }, { extension: true }]);
  assert.equal(notifications, 0);
  assert.equal(ports.isFastModeRejected(model.provider, model.id), true);
  assert.equal(ports.isFastModeRejected("other", model.id), false);
  assert.equal(ports.isFastModeRejected(model.provider, "other"), false);
});

test("never replay after output, cancellation, or an unrelated error", async () => {
  for (const output of ["text_start", "thinking_start", "toolcall_start"] as const) {
    const { ports, send, payloads } = fixture(rejection, output);
    assert.equal((await send().result()).errorMessage, rejection);
    assert.equal(payloads.length, 1);
    assert.equal(ports.isFastModeRejected(model.provider, model.id), false);
  }
  for (const error of [
    '400: [{"param":"service_tier","code":"quota"},{"param":"temperature","code":"invalid_value"}]',
    "Unsupported parameter: temperature",
    "429: service_tier quota exceeded",
    "invalid API key, service_tier: priority",
    rejection,
  ]) {
    const { controller, ports, send, payloads } = fixture(error);
    const stream = send();
    if (error === rejection) controller.abort();
    assert.equal((await stream.result()).errorMessage, error);
    assert.equal(payloads.length, 1);
    assert.equal(ports.isFastModeRejected(model.provider, model.id), false);
  }
});

test("recognizes parameter-specific provider rejections", async () => {
  for (const error of [
    "Unrecognized request argument supplied: service_tier",
    "Unknown field 'service_tier'",
    "Unsupported value: 'service_tier' does not support 'priority' with this model",
    '400: {"param":"service_tier","code":"unsupported_value","message":"Invalid choice"}',
    "当前模型不支持 service_tier 参数",
  ]) {
    const { send, payloads } = fixture(error);
    await send().result();
    assert.equal(payloads.length, 2, error);
  }
});
