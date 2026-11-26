import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import test from "node:test";
import { build } from "esbuild";
import {
  createBundledPiExtensionPlugin,
  createCjsImportMetaUrlPlugin,
  resolveBuildAliases,
  resolveBuildExternal,
} from "./build.mjs";

const cliRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const base = process.platform === "win32" ? "D:/tmp" : tmpdir();

test(
  "bundled CJS runtime loads package piExtensions (including @sinclair/typebox and @picode/plugin-sdk) with zero node_modules",
  { timeout: 60_000 },
  async (t) => {
    await mkdir(base, { recursive: true });
    const output = await mkdtemp(join(base, "picode-pkg-ext-bundle-"));
    t.after(() => rm(output, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }));

    // 复制/构造一套无 node_modules 的独立插件目录，复现生产缓存 / install-view 运行环境。
    const pluginDir = join(output, "plugin-cache", "picode-process");
    await mkdir(join(pluginDir, "extensions"), { recursive: true });
    await mkdir(join(pluginDir, "src"), { recursive: true });
    await writeFile(
      join(pluginDir, "src/process-manager.mjs"),
      `export function createProcessLabel(name) { return "proc:" + name; }\n`,
    );
    await writeFile(
      join(pluginDir, "extensions/processes.ts"),
      `
      import { Type } from "@sinclair/typebox";
      import { createProcessLabel } from "../src/process-manager.mjs";

      const GUI_SYMBOL = Symbol.for("picode.plugin.gui");

      export default function processesExtension(pi: any) {
        const gui = pi[GUI_SYMBOL] ?? pi.gui;
        for (const name of ["process_start", "process_list", "process_output", "process_stop"]) {
          pi.registerTool({
            name,
            label: createProcessLabel(name),
            description: "Manage background process: " + name,
            parameters: Type.Object({ command: Type.Optional(Type.String()) }),
            async execute() {
              return { content: [{ type: "text", text: name }], details: {} };
            },
          });
        }
        gui?.publishState("capsule", { summary: "No running processes", processes: [] });
      }
      `,
    );

    const sdkPluginDir = join(output, "plugin-cache", "sdk-probe");
    await mkdir(sdkPluginDir, { recursive: true });
    const sdkExtPath = join(sdkPluginDir, "probe.ts");
    await writeFile(
      sdkExtPath,
      `
      import { getPluginGui } from "@picode/plugin-sdk";
      export default function (pi: any) {
        const gui = getPluginGui(pi);
        if (!gui) throw new Error("missing gui handle");
        gui.publishState("probe", { ok: true, pluginId: gui.pluginId });
      }
      `,
    );

    const outfile = join(output, "bundled-cli.cjs");
    await build({
      stdin: {
        resolveDir: cliRoot,
        sourcefile: "pkg-ext-bundle-fixture.ts",
        loader: "ts",
        contents: `
        import { mkdtempSync, mkdirSync } from "node:fs";
        import { join } from "node:path";
        import { PluginGuiHub } from "../pi-host/src/plugin-gui-hub.js";
        import { createSdkSessionFactory } from "../pi-host/src/session-factory.js";

        async function main() {
          const root = ${JSON.stringify(output)};
          const cwd = join(root, "ws");
          const agentDir = join(root, "agent");
          mkdirSync(cwd, { recursive: true });
          mkdirSync(agentDir, { recursive: true });

          const hub = new PluginGuiHub();
          const factory = createSdkSessionFactory({
            agentDir,
            isolated: false,
            capabilities: {
              listSubagents: async () => [],
              nativePluginPiExtensions: async ({ sessionId, workspaceIdentity }) => {
                const wKey = workspaceIdentity?.trim() || cwd;
                const mintedProc = hub.mintSessionHandle({
                  pluginId: "picode-process@picode-local",
                  workspaceKey: wKey,
                  sessionId,
                });
                const mintedSdk = hub.mintSessionHandle({
                  pluginId: "sdk-probe@picode-local",
                  workspaceKey: wKey,
                  sessionId,
                });
                return {
                  entries: [
                    {
                      pluginId: "picode-process@picode-local",
                      entryPath: ${JSON.stringify(join(pluginDir, "extensions/processes.ts"))},
                      gui: mintedProc.handle,
                    },
                    {
                      pluginId: "sdk-probe@picode-local",
                      entryPath: ${JSON.stringify(sdkExtPath)},
                      gui: mintedSdk.handle,
                    },
                  ],
                  dispose: () => {
                    mintedProc.dispose();
                    mintedSdk.dispose();
                  },
                };
              },
            },
          });

          const session = await factory({
            sessionId: "sess-bundle-e2e",
            cwd,
            workspacePath: cwd,
            workspaceIdentity: cwd,
            sessionFile: join(root, "sess.jsonl"),
            loadExtensions: true,
            omitHostExtensions: false,
          });

          const activeToolNames = session.toolLoadout?.getActiveToolNames() ?? [];
          const capsule = hub.readSurfaceSnapshot({
            pluginId: "picode-process@picode-local",
            surfaceId: "capsule",
            workspaceKey: cwd,
            sessionId: "sess-bundle-e2e",
          });
          const probe = hub.readSurfaceSnapshot({
            pluginId: "sdk-probe@picode-local",
            surfaceId: "probe",
            workspaceKey: cwd,
            sessionId: "sess-bundle-e2e",
          });

          await session.dispose();
          process.stdout.write(JSON.stringify({
            activeToolNames,
            capsuleSummary: (capsule.state as any)?.summary ?? null,
            probeOk: (probe.state as any)?.ok ?? false,
          }));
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
      banner: {
        js: "globalThis.PI_BUNDLED_NODE=true;globalThis.__zcodeBundleFilename=__filename;",
      },
      plugins: [createCjsImportMetaUrlPlugin(), createBundledPiExtensionPlugin({ cliDirectory: cliRoot })],
      external: resolveBuildExternal(),
      alias: resolveBuildAliases({ cliDirectory: cliRoot, rootDirectory: join(cliRoot, "../..") }),
      logLevel: "silent",
    });

    const { stdout } = await promisify(execFile)(process.execPath, [outfile], {
      cwd: output,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      timeout: 30_000,
      windowsHide: true,
    });
    const parsed = JSON.parse(stdout);
    for (const toolName of ["process_start", "process_list", "process_output", "process_stop"]) {
      assert.ok(
        parsed.activeToolNames.includes(toolName),
        `Expected ${toolName} in active tools, got: ${JSON.stringify(parsed.activeToolNames)}`,
      );
    }
    assert.equal(parsed.capsuleSummary, "No running processes");
    assert.equal(parsed.probeOk, true);
  },
);
