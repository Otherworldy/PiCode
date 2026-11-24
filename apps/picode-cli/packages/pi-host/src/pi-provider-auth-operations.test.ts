import assert from "node:assert/strict";
import test from "node:test";
import {
  createPiProviderAuthOperations,
  type PiProviderAuthMessage,
} from "./pi-provider-auth-operations.js";

const owner = { attachmentId: "desktop", workspaceKey: "workspace" };
const other = { ...owner, attachmentId: "other" };

function harness(login: Parameters<typeof createPiProviderAuthOperations>[0]["login"]) {
  const events: PiProviderAuthMessage[] = [];
  const operations = createPiProviderAuthOperations({
    login,
    logout: async () => ({ status: "ok" }),
  });
  const started = operations.start(owner, "provider", (event) => events.push(event));
  if (started.status !== "accepted") throw new Error("Login not accepted");
  return { operations, events, id: started.operationId };
}

async function flush() {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

test("awaits activation and accepts one answer only from the initiating workspace attachment", async () => {
  const { operations, events, id } = harness(async (_id, interaction) => {
    assert.equal(
      await interaction.prompt({
        type: "select",
        message: "Choose",
        options: [{ id: "one", label: "One" }],
      }),
      "one",
    );
    return { status: "ok" };
  });
  assert.deepEqual(events, []);
  assert.equal(operations.activate(other, id), false);
  assert.equal(operations.activate(owner, id), true);
  const first = events[0];
  assert.equal(first?.kind, "prompt");
  if (first?.kind !== "prompt") return;
  assert.equal(operations.answer(other, id, first.requestId, "one"), false);
  assert.equal(
    operations.answer({ ...owner, workspaceKey: "other" }, id, first.requestId, "one"),
    false,
  );
  assert.equal(operations.answer(owner, id, first.requestId, "invalid"), false);
  assert.equal(operations.answer(owner, id, first.requestId, "one"), true);
  assert.equal(operations.answer(owner, id, first.requestId, "one"), false);
  await flush();
  assert.deepEqual(events.at(-1), { kind: "outcome", result: { status: "ok" } });
});

test("dismisses only the prompt on Pi's prompt abort", async () => {
  const promptAbort = new AbortController();
  const { operations, events, id } = harness(async (_id, interaction) => {
    await assert.rejects(
      interaction.prompt({ type: "manual_code", message: "Code", signal: promptAbort.signal }),
    );
    assert.equal(interaction.signal?.aborted, false);
    return { status: "ok" };
  });
  operations.activate(owner, id);
  promptAbort.abort();
  await flush();
  assert.deepEqual(
    events.map(({ kind }) => kind),
    ["prompt", "dismiss", "outcome"],
  );
});

test("cancels before activation and prevents a later launch", () => {
  const { operations, events, id } = harness(() => {
    throw new Error("unexpected launch");
  });
  assert.equal(operations.cancel(owner, id), true);
  assert.equal(operations.activate(owner, id), false);
  assert.deepEqual(events, []);
  assert.equal(operations.start(owner, "provider", () => {}).status, "accepted");
});

test("abort keeps same-provider admission closed until Pi reports the committed result", async () => {
  const settlement = Promise.withResolvers<void>();
  let aborted = false;
  const { operations, events, id } = harness(async (_id, interaction) => {
    await settlement.promise;
    aborted = interaction.signal?.aborted === true;
    return { status: "ok", warning: "catalog-refresh-failed" };
  });
  operations.activate(owner, id);
  assert.equal(operations.cancel(owner, id), true);
  assert.deepEqual(await operations.logout("provider"), { status: "error", code: "busy" });
  settlement.resolve();
  await flush();
  assert.equal(aborted, true);
  assert.deepEqual(events, [
    { kind: "outcome", result: { status: "ok", warning: "catalog-refresh-failed" } },
  ]);
  assert.deepEqual(await operations.logout("provider"), { status: "ok" });
});

test("detaching withdraws prompts and stops delivery to the detached attachment", async () => {
  const { operations, events, id } = harness(async (_id, interaction) => {
    await assert.rejects(interaction.prompt({ type: "secret", message: "Secret" }));
    return { status: "cancelled" };
  });
  operations.activate(owner, id);
  operations.detach(owner.attachmentId);
  await flush();
  assert.deepEqual(
    events.map(({ kind }) => kind),
    ["prompt"],
  );
  assert.equal(operations.start(other, "provider", () => {}).status, "accepted");
});
