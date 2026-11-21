import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import type { NativePluginToolBinding } from "@picode/contracts";
import { FakePiSession } from "./fake-session.js";
import type { NativePluginCapabilityBinding } from "./native-plugin-capabilities.js";
import { HostSessionRegistry, type HostedSession } from "./session-registry.js";
import type { CreatePiSessionInput } from "./types.js";

it("applies an authorized tool policy without MCP and removes it on revoke", async () => {
  const root = await mkdtemp(join(tmpdir(), "picode-tool-policy-"));
  const binding: NativePluginCapabilityBinding = {
    capabilities: ["toolPolicy"],
    contributions: [
      {
        denyShell: true,
        id: "designs",
        kind: "toolPolicy",
        pathPatterns: ["designs/*.html"],
        required: true,
        tools: ["write"],
        version: 1,
      },
    ],
    epoch: 7,
    installDigest: "f".repeat(64),
    pluginId: "declarative@local",
    storageRoot: root,
  };
  let checkPermission: CreatePiSessionInput["checkPermission"];
  let verified = true;
  const registry = new HostSessionRegistry({
    storageRoot: root,
    nativeSessionsRoot: join(root, "sessions"),
    capabilities: {
      listSubagents: async () => [],
      capabilityBindings: async () => [binding],
      verifyCapabilityBinding: () => verified,
    },
    createSession: async (input) => {
      checkPermission = input.checkPermission;
      assert.ok(checkPermission);
      await assert.rejects(checkPermission({ toolName: "bash", args: {} }), {
        code: "plugin_capability_tool_policy",
      });
      return new FakePiSession(input.sessionId, input.sessionFile);
    },
  });

  try {
    const session = await registry.create({ workspacePath: root });
    try {
      assert.equal(session.mcpTaps, undefined);
      assert.ok(checkPermission);
      const allowed = { toolName: "write", args: { path: "designs/page.html" } };
      const denied = { toolName: "write", args: { path: "src/app.ts" } };
      assert.equal(await checkPermission(allowed), "allow");
      registry.revokePluginCapabilities(binding.pluginId, join(root, "other-host"), 8);
      registry.revokePluginCapabilities(binding.pluginId, root, binding.epoch);
      await assert.rejects(checkPermission(denied), { code: "plugin_capability_tool_policy" });
      verified = false;
      assert.equal(await checkPermission(denied), "allow");
      verified = true;
      await assert.rejects(checkPermission(denied), { code: "plugin_capability_tool_policy" });
      registry.revokePluginCapabilities(binding.pluginId, root, binding.epoch + 1);
      assert.equal(await checkPermission(denied), "allow");
    } finally {
      await session.dispose();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

for (const profile of ["desktop-continuous", "web-remote-replayable"] as const) {
  it(`projects and clears native tool status on ${profile}`, { timeout: 15_000 }, async () => {
    const root = await mkdtemp(join(tmpdir(), "picode-tool-status-"));
    const binding: NativePluginToolBinding = {
      kind: "status",
      entryPath: join(root, "tool.mjs"),
      rootPath: root,
      epoch: 1,
      installDigest: "f".repeat(64),
      pluginId: "status@local",
      storageRoot: root,
      tool: { name: "report_status", description: "Report status", inputSchema: {} },
    };
    let runTool: CreatePiSessionInput["runNativePluginTool"];
    let revokedPlugin: string | undefined;
    let session: HostedSession | undefined;
    const registry = new HostSessionRegistry({
      profile,
      storageRoot: root,
      nativeSessionsRoot: join(root, "sessions"),
      capabilities: {
        listSubagents: async () => [],
        verifyNativePluginTool: (tool) => tool.pluginId !== revokedPlugin,
        verifyNativePluginToolInstall: async () => true,
      },
      createSession: async (input) => {
        runTool = input.runNativePluginTool;
        return Object.assign(new FakePiSession(input.sessionId, input.sessionFile), {
          reloadResources: async () => undefined,
        });
      },
    });
    try {
      await writeFile(
        binding.entryPath,
        `
        import { createInterface } from "node:readline";
        const emit = (frame) => console.log(JSON.stringify(frame));
        createInterface({ input: process.stdin }).once("line", (line) => {
          const { args } = JSON.parse(line);
          emit({ type: "status", key: "step", text: args.text });
          if (args.finish) emit({ type: "result", text: "done" });
        });
      `,
      );
      const hosted = await registry.create({ workspacePath: root });
      session = hosted;
      assert.ok(runTool);
      const invoke = runTool;
      const statuses = () => hosted.projector.getSnapshot().extensionStatuses ?? [];
      const changes: string[][] = [];
      const published = new Map<string, () => void>();
      hosted.onDeltas((deltas) => {
        for (const delta of deltas) {
          if (delta.op !== "state.updated" || delta.patch.extensionStatuses === undefined) continue;
          const texts = delta.patch.extensionStatuses.map(({ text }) => text);
          changes.push(texts);
          for (const text of texts) published.get(text)?.();
        }
      });
      const start = async (text: string, callId: string, tool = binding) => {
        const ready = Promise.withResolvers<void>();
        published.set(text, ready.resolve);
        const stopped = invoke(tool, { text }, callId).then(
          () => undefined,
          (error: unknown) => error,
        );
        await Promise.race([ready.promise, stopped]);
        published.delete(text);
        assert.ok(statuses().some((status) => status.text === text));
        return { stopped };
      };

      const old = await start("before reload", "call-1");
      const parallel = await start("parallel", "call-1");
      assert.equal(new Set(statuses().map(({ key }) => key)).size, 2);
      assert.equal(await invoke(binding, { text: "finishing", finish: true }, "call-1"), "done");
      assert.ok(changes.some((texts) => texts.includes("finishing")));
      assert.deepEqual(statuses().map(({ text }) => text).sort(), ["before reload", "parallel"]);
      const reloaded = hosted.reloadResources();
      assert.deepEqual(statuses(), []);
      await reloaded;
      assert.ok((await old.stopped) instanceof Error);
      assert.ok((await parallel.stopped) instanceof Error);
      assert.deepEqual(statuses(), []);

      const revoked = await start("before revoke", "call-3");
      const closing = await start("before close", "call-3", {
        ...binding,
        pluginId: "other@local",
      });
      revokedPlugin = binding.pluginId;
      registry.revokePluginCapabilities(binding.pluginId, root, binding.epoch + 1);
      assert.deepEqual(
        statuses().map(({ text }) => text),
        ["before close"],
      );
      assert.match(String(await revoked.stopped), /plugin_capability_revoked/);

      await hosted.dispose();
      assert.ok((await closing.stopped) instanceof Error);
      assert.deepEqual(statuses(), []);
    } finally {
      await session?.dispose();
      // Windows 终止子进程后，工作目录可能仍被短暂占用。
      await rm(root, { recursive: true, force: true, maxRetries: 5 });
    }
  });
}
