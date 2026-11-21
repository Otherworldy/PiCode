import assert from "node:assert/strict";
import test from "node:test";
import type { NativePluginToolBinding } from "@picode/contracts";
import { ExtensionUiHost } from "./extension-ui-host.js";
import { runHostNativePluginTool } from "./native-plugin-tool-host.js";

const binding: NativePluginToolBinding = {
  pluginId: "sample@picode-local",
  kind: "ask",
  epoch: 1,
  storageRoot: "storage",
  installDigest: "digest",
  rootPath: "root",
  entryPath: "entry.mjs",
  tool: { name: "ask_user_question", description: "Ask", inputSchema: { type: "object" } },
};
const questions = [{ question: "Which?", options: [{ label: "One" }, { label: "Two" }] }];

test("a non-Pi caller can execute the tool and settle through the existing Host UI", async () => {
  const ui = new ExtensionUiHost();
  const result = runHostNativePluginTool({
    binding,
    args: {},
    ui,
    publish: () => {},
    verify: () => true,
    invoke: async ({ ask, signal }) => JSON.stringify(await ask(questions, signal)),
  });
  const [pending] = ui.snapshot().pending;
  assert.ok(pending);
  assert.equal(
    ui.respond({ id: pending.interactionId, content: { answers: { Which: "One" } } }),
    true,
  );
  assert.deepEqual(JSON.parse(await result), { answers: { answers: { Which: "One" } } });
  assert.deepEqual(ui.snapshot().pending, []);
});

test("empty acceptance is not cancellation", async () => {
  const ui = new ExtensionUiHost();
  const result = runHostNativePluginTool({
    binding,
    args: {},
    ui,
    publish: () => {},
    verify: () => true,
    invoke: async ({ ask, signal }) => JSON.stringify(await ask(questions, signal)),
  });
  const [pending] = ui.snapshot().pending;
  assert.ok(pending);
  assert.equal(ui.respond({ id: pending.interactionId, confirmed: true }), true);
  assert.deepEqual(JSON.parse(await result), { answers: { answers: {} } });
});

test("checks authorization before starting the entry", async () => {
  await assert.rejects(
    runHostNativePluginTool({
      binding,
      args: {},
      ui: new ExtensionUiHost(),
      publish: () => {},
      verify: () => false,
      status: () => assert.fail("the unauthorized entry must not project status"),
      invoke: () => assert.fail("the unauthorized entry must not start"),
    }),
    { code: "plugin_capability_revoked" },
  );
});

test("checks the status binding before each notification is projected", async () => {
  const statusBinding = { ...binding, kind: "status" as const };
  const events: Array<[string, string]> = [];
  let authorized = true;
  await assert.rejects(
    runHostNativePluginTool({
      binding: statusBinding,
      args: {},
      ui: new ExtensionUiHost(),
      publish: () => {},
      verify: (candidate) => candidate === statusBinding && authorized,
      status: (key, text) => events.push([key, text]),
      invoke: async ({ kind, status }) => {
        assert.equal(kind, "status");
        assert.ok(status);
        status("status:job", "Working");
        authorized = false;
        status("progress:job", "Late update");
        return "Done";
      },
    }),
    { code: "plugin_capability_revoked" },
  );
  assert.deepEqual(events, [["status:job", "Working"]]);
});

test("a status binding cannot project a questionnaire", async () => {
  const ui = new ExtensionUiHost();
  await assert.rejects(
    runHostNativePluginTool({
      binding: { ...binding, kind: "status" },
      args: {},
      ui,
      publish: () => assert.fail("status must not publish a questionnaire"),
      verify: () => true,
      invoke: async ({ ask, signal }) => JSON.stringify(await ask(questions, signal)),
    }),
    { code: "plugin_tool_protocol_error" },
  );
  assert.deepEqual(ui.snapshot().pending, []);
});

test("a changed install is rejected before executing the entry", async () => {
  await assert.rejects(
    runHostNativePluginTool({
      binding,
      args: {},
      ui: new ExtensionUiHost(),
      publish: () => {},
      verify: () => true,
      verifyInstall: async () => false,
      invoke: () => assert.fail("the stale entry must not start"),
    }),
    { code: "plugin_capability_stale_install" },
  );
});

test("malformed questions and cancelled invocations leave no pending interaction", async () => {
  const ui = new ExtensionUiHost();
  const run = (input: unknown, signal?: AbortSignal) =>
    runHostNativePluginTool({
      binding,
      args: {},
      ui,
      publish: () => {},
      verify: () => true,
      signal,
      invoke: async ({ ask, signal }) => JSON.stringify(await ask(input, signal)),
    });
  await assert.rejects(run([{ question: 1 }]), /invalid questions/i);
  assert.equal(ui.snapshot().pending.length, 0);
  const stop = new AbortController();
  const waiting = run(questions, stop.signal);
  assert.equal(ui.snapshot().pending.length, 1);
  stop.abort(new Error("Stopped"));
  await assert.rejects(waiting, /Stopped/);
  assert.equal(ui.snapshot().pending.length, 0);
});
