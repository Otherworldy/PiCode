import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import test from "node:test";
import { build } from "esbuild";
import { createCjsImportMetaUrlPlugin } from "./build.mjs";

const cliRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const base = process.platform === "win32" ? "D:/tmp" : tmpdir();

test(
  "the bundled built-in Pi SDK reaches its first OAuth prompt",
  { timeout: 60_000 },
  async (t) => {
    await mkdir(base, { recursive: true });
    const output = await mkdtemp(join(base, "picode-pi-oauth-bundle-"));
    t.after(() => rm(output, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }));
    const outfile = join(output, "fixture.cjs");
    await build({
      stdin: {
        resolveDir: cliRoot,
        sourcefile: "pi-oauth-bundle-fixture.ts",
        loader: "ts",
        contents: `
        import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
        import { createPiProviderAuthAdapter } from "../pi-host/src/pi-provider-auth.js";
        import { ensurePiSdk, piCoding } from "../pi-host/src/pi-sdk.js";
        async function main() {
          await ensurePiSdk();
          const runtime = await piCoding().ModelRuntime.create({
            credentials: new InMemoryCredentialStore(),
            modelsPath: null,
            refreshOnCreate: false,
          });
          const adapter = createPiProviderAuthAdapter(runtime);
          const controller = new AbortController();
          const abortReason = new Error("stop before network access");
          let promptType = "none";
          const result = await adapter.login("anthropic", {
            signal: controller.signal,
            async prompt(prompt) {
              promptType = prompt.type;
              controller.abort(abortReason);
              throw abortReason;
            },
            notify() {},
          });
          const credentials = await runtime.listCredentials();
          process.stdout.write(JSON.stringify({ promptType, result, credentialCount: credentials.length }));
        }
        void main().catch((error) => {
          process.stderr.write(error instanceof Error ? error.stack ?? error.message : String(error));
          process.exitCode = 1;
        });
      `,
      },
      outfile,
      bundle: true,
      format: "cjs",
      platform: "node",
      target: "node22",
      banner: { js: "globalThis.__zcodeBundleFilename=__filename;" },
      plugins: [createCjsImportMetaUrlPlugin()],
      external: ["playwright-core", "koffi"],
      logLevel: "silent",
    });
    const env = { ...process.env };
    delete env.ZCODE_PI_SDK;
    const { stdout } = await promisify(execFile)(process.execPath, [outfile], {
      env,
      timeout: 30_000,
      windowsHide: true,
    });
    assert.deepEqual(JSON.parse(stdout), {
      promptType: "select",
      result: { status: "cancelled" },
      credentialCount: 0,
    });
  },
);
