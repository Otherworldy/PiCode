import assert from "node:assert/strict";
import { test } from "node:test";
import { createNativePluginSettingsRunner } from "./native-plugin-settings-runner.js";

test("awaits the late child shutdown when the surface closes during assembly", async () => {
  let exited = false;
  let released = 0;
  const shutdown = Promise.withResolvers<void>();
  const assembly = Promise.withResolvers<Awaited<ReturnType<Parameters<typeof createNativePluginSettingsRunner>[0]["create"]>>>();
  const surface = createNativePluginSettingsRunner({
    create: () => assembly.promise,
    onClose: () => { released += 1; },
  });
  const call = assert.rejects(surface.invoke("read", undefined), /closed|unavailable/);
  const close = surface.close();
  assert.equal(surface.close(), close);
  assembly.resolve({
    async dispose() { await shutdown.promise; exited = true; },
    runner: {
      async invoke() { assert.fail("closed runner was invoked"); },
      async watchHostSettings() { assert.fail("closed runner subscribed"); },
    },
  });
  await Promise.resolve();
  assert.equal(exited, false);
  assert.equal(released, 1);
  shutdown.resolve();
  await close;
  await call;
  assert.equal(exited, true);
});

test("exposes failed assembly closure and tracks disposal before a replacement", async () => {
  const drained = Promise.withResolvers<void>();
  const closures: Promise<void>[] = [];
  const surface = createNativePluginSettingsRunner({
    async create() {
      return {
        dispose: () => drained.promise,
        runner: {
          async invoke() { assert.fail("failed runner was invoked"); },
          async watchHostSettings() { throw new Error("binding changed"); },
        },
      };
    },
    onClose: (closing) => closures.push(closing),
  });
  await assert.rejects(surface.invoke("read", undefined), /unavailable/);
  assert.equal(surface.closed, true);
  assert.equal(closures.length, 1);
  assert.equal(surface.close(), closures[0]);
  drained.resolve();
  await surface.close();
});
