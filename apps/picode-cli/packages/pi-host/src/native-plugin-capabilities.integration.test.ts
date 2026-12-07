import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import type { NativePluginToolBinding } from "@picode/contracts";
import { FakePiSession } from "./fake-session.js";
import type { NativePluginCapabilityBinding } from "./native-plugin-capabilities.js";
import { createSdkSessionFactory } from "./session-factory.js";
import { replayPiJsonl } from "./jsonl-history.js";
import { PiToV4Projector } from "./projector.js";
import { HostSessionRegistry, type HostedSession } from "./session-registry.js";
import type { CreatePiSessionInput, PiSessionPort } from "./types.js";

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

for (const profile of ["continuous", "replayable"] as const) {
  it(
    `projects actual native questions and restores each invocation on ${profile}`,
    { timeout: 15_000 },
    async (t) => {
      const root = await mkdtemp(join(tmpdir(), "picode-native-ask-"));
      const binding: NativePluginToolBinding = {
        kind: "ask",
        entryPath: join(root, "tool.mjs"),
        rootPath: root,
        epoch: 1,
        installDigest: "f".repeat(64),
        pluginId: "ask@local",
        storageRoot: root,
        tool: {
          name: "choose_destination",
          description: "Choose",
          inputSchema: { type: "object", properties: { mode: { type: "string" } } },
        },
      };
      await writeFile(
        binding.entryPath,
        `
    import { createInterface } from "node:readline";
    const emit = (frame) => console.log(JSON.stringify(frame));
    let mode;
    createInterface({ input: process.stdin }).on("line", (line) => {
      const frame = JSON.parse(line);
      if (frame.type === "invoke") {
        mode = frame.args.mode ?? "success";
        if (mode === "no-ask") {
          emit({ type: "result", text: "automatic destination" });
        } else {
          emit({ type: "ask", questions: [{
            question: " Where? (" + mode + ") ", header: " Destination ", multiSelect: true,
            options: [{ label: " A ", description: " First ", preview: " Example " }, { label: " B " }],
          }] });
        }
      } else if (frame.type === "answer") {
        emit(mode === "error"
          ? { type: "error", message: "destination unavailable" }
          : { type: "result", text: JSON.stringify(frame.result) });
      }
    });
  `,
      );
      const cases = [
        { args: {}, mode: "success", status: "success", output: '{"answers":{"answer_0":"A"}}' },
        {
          args: { mode: "no-ask" },
          mode: "no-ask",
          status: "success",
          output: "automatic destination",
        },
        {
          args: { mode: "decline" },
          mode: "decline",
          status: "error",
          output: "User declined to answer questions",
        },
        {
          args: { mode: "error" },
          mode: "error",
          status: "error",
          output: "destination unavailable",
        },
      ] as const;
      let request = 0;
      const createSession = createSdkSessionFactory({
        agentDir: join(root, "agent"),
        capabilities: { listSubagents: async () => [], nativePluginTools: async () => [binding] },
        stream: async function* () {
          const current = cases[Math.floor(request / 2)];
          if (request++ % 2 === 0 && current) {
            // Pi 可在不同模型响应复用调用 ID，历史问卷只能关联该次结果。
            yield {
              type: "tool_call",
              id: "call-ask",
              name: binding.tool.name,
              arguments: current.args,
            };
          } else {
            yield { type: "text", text: "Done" };
          }
          yield { type: "done" };
        },
      });
      let pi: PiSessionPort | undefined;
      const registry = new HostSessionRegistry({
        profile,
        storageRoot: root,
        nativeSessionsRoot: join(root, "sessions"),
        readTitleSummarySettings: async () => ({ enabled: false }),
        capabilities: {
          listSubagents: async () => [],
          verifyNativePluginTool: () => true,
          verifyNativePluginToolInstall: async () => true,
        },
        createSession: async (input) => (pi = await createSession(input)),
      });
      let hosted: HostedSession | undefined;
      t.after(async () => {
        await hosted?.dispose();
        await rm(root, { recursive: true, force: true, maxRetries: 5 });
      });
      const session = (hosted = await registry.create({ workspacePath: root }));
      const toolRows = (projector: PiToV4Projector) =>
        projector.getSnapshot().rows.window.filter((row) => row.kind === "toolCall");
      const questionInput = (mode: string) => ({
        questions: [
          {
            question: `Where? (${mode})`,
            header: "Destination",
            multiSelect: true,
            options: [
              { value: "A", label: "A", description: "First", preview: "Example" },
              { value: "B", label: "B" },
            ],
          },
        ],
      });
      assert.ok(pi);
      for (const { args, mode } of cases) {
        const pending = Promise.withResolvers<string>();
        const unsub = session.onDeltas(() => {
          const interaction = session.projector.getSnapshot().pendingInteractions[0];
          if (interaction) pending.resolve(interaction.interactionId);
        });
        const turn = pi.prompt(`Choose a destination (${mode})`).then(() => session.waitTurn());
        const interactionId = await Promise.race([pending.promise, turn.then(() => undefined)]);
        unsub();
        if (mode === "no-ask") {
          assert.equal(interactionId, undefined);
        } else {
          assert.ok(interactionId, JSON.stringify(session.projector.getSnapshot().rows.window));
          const waiting = toolRows(session.projector).at(-1);
          assert.equal(
            session.ui.respond(
              mode === "decline"
                ? { id: interactionId, cancelled: true }
                : { id: interactionId, value: "A" },
            ),
            true,
          );
          assert.equal(waiting?.toolName, "AskUserQuestion");
          assert.equal(waiting?.status, "running");
          assert.equal(waiting?.inputText, JSON.stringify(args));
          assert.deepEqual(waiting?.input, questionInput(mode));
        }
        await turn;
        assert.deepEqual(session.projector.getSnapshot().pendingInteractions, []);
      }

      const history = await readFile(session.sessionFile, "utf8");
      const recordedQuestions = history
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
        .filter((entry) => entry.type === "custom" && entry.customType === "picode-native-ask")
        .map((entry) => entry.data);
      assert.deepEqual(
        recordedQuestions,
        cases
          .filter(({ mode }) => mode !== "no-ask")
          .map(({ mode }) => ({ toolCallId: "call-ask", ...questionInput(mode) })),
      );
      const cold = new PiToV4Projector(session.sessionId, "cold");
      cold.replay(replayPiJsonl(history));
      for (const projector of [session.projector, cold]) {
        assert.deepEqual(
          toolRows(projector).map(({ toolName, status, input, inputText, output, error }) => ({
            toolName,
            status,
            input,
            inputText,
            output,
            error,
          })),
          cases.map(({ args, mode, status, output }) => ({
            toolName: mode === "no-ask" ? binding.tool.name : "AskUserQuestion",
            status,
            input: mode === "no-ask" ? undefined : questionInput(mode),
            inputText: JSON.stringify(args),
            output: { text: output },
            error: status === "error" ? { code: "tool.error", message: output } : undefined,
          })),
        );
        assert.deepEqual(projector.getSnapshot().pendingInteractions, []);
      }
    },
  );
}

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
