import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { resolveBuiltinProviderBuildEnvironment } from "./builtin-provider-config.mjs";

async function createEnvFixture(t, files) {
  const dir = await mkdtemp(join(tmpdir(), "picode-builtin-env-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const [name, content] of Object.entries(files)) {
    await writeFile(join(dir, name), content, "utf8");
  }
  return dir;
}

test("explicit ZCODE_ENV wins over the fallback", async (t) => {
  const root = await createEnvFixture(t, {});
  assert.equal(
    await resolveBuiltinProviderBuildEnvironment({
      root,
      env: { ZCODE_ENV: "test" },
      fallbackEnvironment: "production",
    }),
    "test",
  );
  assert.equal(
    await resolveBuiltinProviderBuildEnvironment({
      root,
      env: { ZCODE_ENV: "production" },
      fallbackEnvironment: "test",
    }),
    "production",
  );
});

test("fallback defaults to test for callers that do not opt in", async (t) => {
  const root = await createEnvFixture(t, {});
  assert.equal(await resolveBuiltinProviderBuildEnvironment({ root, env: {} }), "test");
});

test("desktop packaging fallback resolves to production when nothing sets ZCODE_ENV", async (t) => {
  const root = await createEnvFixture(t, {});
  assert.equal(
    await resolveBuiltinProviderBuildEnvironment({
      root,
      env: {},
      fallbackEnvironment: "production",
    }),
    "production",
  );
});

test(".env files still override the fallback", async (t) => {
  const root = await createEnvFixture(t, { ".env": "ZCODE_ENV=test\n" });
  assert.equal(
    await resolveBuiltinProviderBuildEnvironment({
      root,
      env: { NODE_ENV: "development" },
      fallbackEnvironment: "production",
    }),
    "test",
  );
});

test("invalid ZCODE_ENV still fails instead of falling back", async (t) => {
  const root = await createEnvFixture(t, {});
  await assert.rejects(
    resolveBuiltinProviderBuildEnvironment({
      root,
      env: { ZCODE_ENV: "staging" },
      fallbackEnvironment: "production",
    }),
    /Invalid ZCODE_ENV for Built-in Provider build: staging/,
  );
});
