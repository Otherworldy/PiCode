import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { runZcodeSubagent } from "./host-capabilities.js";
import { createDelegateProvider } from "./model-delegate.js";
import { PluginGuiHub } from "./plugin-gui-hub.js";

for (const scenario of [
  "selected",
  "disabled",
  "unselected",
  "hidden",
  "cancelled",
  "denied",
  "missing",
  "status",
] as const) {
  test(
    `native package tool through a Pi child session (${scenario})`,
    { timeout: 20_000 },
    async (t) => {
      const base = process.platform === "win32" ? "D:/tmp" : tmpdir();
      await mkdir(base, { recursive: true });
      const cwd = await mkdtemp(join(base, "picode-child-native-tool-"));
      const agentDir = join(cwd, "agent");
      await mkdir(agentDir);
      const hub = new PluginGuiHub();
      t.after(async () => {
        hub.dispose();
        await rm(cwd, { recursive: true, force: true });
      });
      const entryPath = join(cwd, "native.mjs");
      await writeFile(
        entryPath,
        `export default (pi) => {
      pi.gui.onCall("probe", async () => true);
      if (${JSON.stringify(scenario)} === "hidden") pi.gui.toolVisibility?.set([]);
      for (const name of ["native_probe", "native_other"]) {
        pi.registerTool({
          name, label: name, description: "fixture", parameters: { type: "object" },
          execute: async (_, __, ___, ____, ctx) => ({
            content: [{type: "text", text: pi.gui.sessionId === ctx.sessionManager.getSessionId()
              ? "native-output" : "wrong-session"}], details: {},
          }),
        });
      }
    };`,
      );
      let available = scenario !== "missing";
      let disposed = 0;
      let scopes = 0;
      let childId = "";
      const checked: string[] = [];
      const results: string[] = [];
      const modelToolNames: string[] = [];
      const abort = new AbortController();
      const provider = createDelegateProvider({
        async *stream({ messages, tools }) {
          modelToolNames.push(...(tools ?? []).map((tool) => (tool as { name: string }).name));
          const result = (messages as { role: string; content?: unknown }[]).find(
            (message) => message.role === "toolResult",
          );
          if (result || scenario === "unselected") {
            if (result) results.push(JSON.stringify(result.content));
            yield { type: "text", text: "completed" };
          } else {
            if (scenario === "disabled") available = false;
            yield { type: "tool_call", id: "probe-call", name: toolName, arguments: {} };
          }
          yield { type: "done" };
        },
      });
      const runtime = await ModelRuntime.create({
        credentials: new InMemoryCredentialStore(),
        modelsPath: null,
        refreshOnCreate: false,
        allowModelNetwork: false,
      });
      runtime.registerNativeProvider(provider.provider);
      const toolName = scenario === "status" ? "status_probe" : "native_probe";
      const result = await runZcodeSubagent({
        cwd,
        agentDir,
        parentSessionFile: join(cwd, "parent.jsonl"),
        modelRuntime: runtime,
        model: provider.model,
        task: "Try the native plugin tool",
        signal: abort.signal,
        profile: {
          name: "scout",
          description: "Probe",
          systemPrompt: "Probe",
          toolsSource: "override",
          tools: scenario === "unselected" ? ["read"] : [toolName],
        },
        check: async ({ toolName }) => {
          checked.push(toolName);
          return scenario === "denied" || scenario === "hidden" ? "deny" : "allow";
        },
        onStarted: (id) => {
          assert.equal(id, childId || id);
          if (scenario === "cancelled") abort.abort();
        },
        listNativeStatusTools: async () => [
          {
            pluginId: "test",
            kind: "status",
            entryPath,
            rootPath: cwd,
            storageRoot: cwd,
            installDigest: "fixture",
            epoch: 1,
            tool: { name: "status_probe", description: "Probe", inputSchema: { type: "object" } },
          },
        ],
        runNativePluginTool: async (binding, args, callId, signal) => {
          assert.equal(scenario, "status");
          assert.equal(binding.tool.name, "status_probe");
          assert.deepEqual(args, {});
          assert.equal(callId, "probe-call");
          assert.equal(signal?.aborted, false);
          return "status-output";
        },
        nativePiExtensions: async (sessionId) => {
          scopes++;
          childId = sessionId;
          const minted = hub.mintSessionHandle({ pluginId: "test", workspaceKey: cwd, sessionId });
          return {
            entries: [
              { pluginId: "test", entryPath, gui: minted.handle, isCurrent: () => available },
            ],
            dispose: () => {
              disposed++;
              minted.dispose();
            },
          };
        },
      });
      if (scenario === "unselected") {
        assert.equal(scopes, 0);
        assert.ok(!modelToolNames.includes("native_probe"));
      } else {
        assert.equal(scopes, 1);
        assert.equal(disposed, 1);
        assert.equal(
          await hub.dispatchCall({
            pluginId: "test",
            workspaceKey: cwd,
            sessionId: childId,
            method: "probe",
          }),
          undefined,
        );
      }
      assert.ok(!modelToolNames.includes("native_other"));
      if (scenario === "missing") {
        assert.match(result, /tools not available: native_probe/);
        assert.deepEqual(modelToolNames, []);
        return;
      }
      if (scenario === "cancelled") {
        assert.match(result, /subagent cancelled/);
        assert.deepEqual(modelToolNames, []);
        return;
      }
      assert.match(result, /completed/);
      if (scenario !== "unselected") {
        assert.equal(modelToolNames.includes(toolName),scenario !== "hidden");
        assert.deepEqual(checked, [toolName]);
        assert.match(
          results.join(),
          scenario === "status"
            ? /status-output/
            : scenario === "selected"
              ? /native-output/
              : scenario === "disabled"
                ? /no longer available/
                : /denied|blocked/i,
        );
      }
    },
  );
}
