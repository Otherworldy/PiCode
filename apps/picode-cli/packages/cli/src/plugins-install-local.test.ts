import assert from "node:assert/strict";
import test from "node:test";
import type { GlobalOptions, RunContext } from "@picode/shared-types";
import { runPluginsCommand } from "./plugins-command.js";

function createContext(): { ctx: RunContext; stdout: string[]; stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const ctx = {
    argv: [],
    stdin: process.stdin,
    stderr: { write: (chunk: string) => stderr.push(chunk) },
    stdout: { write: (chunk: string) => stdout.push(chunk) },
  } as unknown as RunContext;
  return { ctx, stderr, stdout };
}

const options: GlobalOptions = {
  force: false,
  json: false,
  noColor: true,
  verbose: false,
};

test("plugins install-local installs from a local path without touching the marketplace", async () => {
  const { ctx, stdout } = createContext();
  const calls: Array<{ path: string; workingDirectory: string }> = [];
  const exitCode = await runPluginsCommand(
    ctx,
    options,
    {
      cwd: () => "D:/work",
      installLocalPlugin: async ({ path, workingDirectory }) => {
        calls.push({ path, workingDirectory: workingDirectory ?? "" });
        return {
          dependencyClosure: ["ask-me@picode-local"],
          installedPlugins: [
            {
              id: "ask-me@picode-local",
              name: "ask-me",
              marketplace: "picode-local",
              version: "1.0.0",
              enabled: true,
              installPath: "D:/plugins/cache/ask-me@picode-local",
              installedAt: "2026-01-01T00:00:00.000Z",
              scope: "user" as const,
            },
          ],
          diagnostics: [],
        };
      },
    },
    ["install-local", "./pkg"],
  );

  assert.equal(exitCode, 0);
  assert.deepEqual(calls, [{ path: "./pkg", workingDirectory: "D:/work" }]);
  const output = stdout.join("");
  assert.match(output, /Installed plugin ask-me@picode-local \(1\.0\.0\) \[enabled\]/);
});

test("plugins install-local reports adapter diagnostics and exits non-zero", async () => {
  const { ctx, stderr } = createContext();
  const exitCode = await runPluginsCommand(
    ctx,
    options,
    {
      cwd: () => "D:/work",
      installLocalPlugin: async () => ({
        dependencyClosure: [],
        installedPlugins: [],
        diagnostics: [
          {
            code: "plugin_manifest_invalid",
            message: "Plugin manifest not found: D:/pkg",
            severity: "error" as const,
          },
        ],
      }),
    },
    ["install-local", "D:/pkg"],
  );

  assert.equal(exitCode, 1);
  const output = stderr.join("");
  assert.match(output, /Failed to install plugin from D:\/pkg/);
  assert.match(output, /plugin_manifest_invalid/);
});

test("plugins install-local requires exactly one path", async () => {
  const { ctx, stderr } = createContext();
  const exitCode = await runPluginsCommand(ctx, options, { cwd: () => "D:/work" }, [
    "install-local",
  ]);

  assert.equal(exitCode, 1);
  assert.match(stderr.join(""), /install-local <path>/);
});
