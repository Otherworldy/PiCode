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

it("isolates pending tool pages by actual execution, workspace identity and installation", async () => {
  const { ExtensionUiHost } = await import("./extension-ui-host.js");
  const owner = new ExtensionUiHost(undefined, { workspaceKey: "remote:a", sessionId: "s" });
  const other = new ExtensionUiHost(undefined, { workspaceKey: "remote:b", sessionId: "s" });
  const changes: number[] = [];
  let granted = true;
  const accepted: string[] = [];
  const source = {
    record: async (receipt: { interactionId: string }) => {
      accepted.push(receipt.interactionId);
    },
    pluginId: "capture",
    surfaceId: "form",
    generation: "install-a",
    toolName: "inspect",
    authorize: () => (granted ? ("available" as const) : ("not_granted" as const)),
  };
  const meta = { workspaceKey: "remote:a", sessionId: "s", toolCallId: "same-model-id", ...source };
  const declaration = {
    version: 1 as const,
    title: "Evidence",
    fields: [{ id: "note", label: "Note", accepts: ["text" as const] }],
  };
  const bind = () =>
    owner.toolInteractions.bind(meta, () => changes.push(owner.snapshot().pending.length));
  const idle = bind();
  idle.close();
  assert.deepEqual(changes, []);
  const first = bind(),
    second = bind();
  const a = first.handle.request(declaration),
    b = second.handle.request(declaration);
  const [one, two] = owner.snapshot().pending;
  assert.ok(one && two && one.interactionId !== two.interactionId);
  assert.equal(one.payload.kind === "userInput" && one.payload.toolCallId, meta.toolCallId);
  assert.equal(other.snapshot().pending.length, 0);
  await assert.rejects(first.handle.request(declaration), { code: "already_requested" });
  assert.equal(owner.respond({ id: one.interactionId, confirmed: true }), false);
  assert.equal(owner.allowPendingApprovals(), false);
  const client = {
    ...meta,
    interactionId: two.interactionId,
    instanceId: "p2",
    attachmentId: "desktop",
    connectionGeneration: 1,
    isCurrent: () => true,
  };
  assert.throws(
    () => other.toolInteractions.review(one.interactionId, client, { status: "cancelled" }),
    { code: "missing_target" },
  );
  assert.throws(
    () =>
      owner.toolInteractions.review(
        one.interactionId,
        { ...client, workspaceKey: "remote:b" },
        { status: "cancelled" },
      ),
    { code: "stale_binding" },
  );
  assert.throws(
    () =>
      owner.toolInteractions.review(two.interactionId, client, {
        status: "submitted",
        answers: [{ fieldId: "wrong", text: "X" }],
      }),
    { code: "invalid_answer" },
  );
  const answer = { status: "submitted" as const, answers: [{ fieldId: "note", text: "B" }] };
  const ticket = owner.toolInteractions.review(two.interactionId, client, answer);
  answer.answers[0]!.text = "changed after review";
  assert.throws(
    () => owner.toolInteractions.review(one.interactionId, client, { status: "cancelled" }),
    { code: "stale_binding" },
  );
  await owner.toolInteractions.confirm(two.interactionId, client, ticket);
  assert.deepEqual(await b, { status: "submitted", answers: [{ fieldId: "note", text: "B" }] });
  assert.deepEqual(accepted, [two.interactionId]);
  assert.deepEqual(
    owner.snapshot().pending.map((p) => p.interactionId),
    [one.interactionId],
  );
  const revoked = assert.rejects(a, { code: "not_granted" });
  granted = false;
  owner.toolInteractions.recheck("capture");
  await revoked;
  await assert.rejects(bind().handle.request(declaration), { code: "not_granted" });
  assert.equal(owner.snapshot().pending.length, 0);
  first.close();
  second.close();
});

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

it(
  "real registered package tool remains executable on denial; a mounted route alone can publish one wait",
  { timeout: 20000 },
  async (t) => {
    const { PluginGuiHub } = await import("./plugin-gui-hub.js");
    const root = await mkdtemp(join(tmpdir(), "picode-execute-interaction-"));
    const hub = new PluginGuiHub();
    let session: HostedSession | undefined;
    t.after(async () => {
      await session?.dispose();
      hub.dispose();
      await rm(root, { recursive: true, force: true, maxRetries: 4 });
    });
    const entryPath = join(root, "tool.mjs"),
      pluginId = "inspect@local";
    await writeFile(
      entryPath,
      `
  import { getToolInteraction } from "@picode/plugin-sdk";
  export default function(pi) {
    if (getToolInteraction(pi)) throw new Error("unexpected factory handle");
    pi.registerTool({name:"inspect_case",label:"Inspect",description:"Inspect a case",
      parameters:{type:"object",properties:{ask:{type:"boolean"}}},
      async execute(id,args,signal,update,ctx){
        let text="regular";
        if(args.ask){try{
          const a=await getToolInteraction(ctx).request({version:1,title:"Check",fields:[{id:"note",label:"Note",accepts:["text"]}]});
          text=a.status;
        }catch(e){text=e.code||e.message}}
        return {content:[{type:"text",text}],details:{}};
      }});
  }`,
    );
    const { fixture } = await import("../test/fixtures/image-pipeline.js");
    const f = await fixture(
      t,
      [false, true, true, true, false].flatMap((ask) => [
        { tool: "inspect_case", args: { ask } },
        {},
      ]),
    );
    let access: "available" | "not_granted" = "not_granted",
      route = false;
    const create = createSdkSessionFactory({
      agentDir: f.agentDir,
      modelRuntime: f.modelRuntime,
      capabilities: {
        listSubagents: async () => [],
        nativePluginPiExtensions: async ({ sessionId, workspaceIdentity }) => {
          const handle = hub.mintSessionHandle({
            sessionId,
            pluginId,
            workspaceKey: workspaceIdentity ?? root,
          });
          return {
            entries: [
              {
                pluginId,
                entryPath,
                gui: handle.handle,
                toolInteractions: [
                  {
                    toolName: "inspect_case",
                    surfaceId: "answer",
                    generation: "g",
                    captureAccess: () => () => access,
                  },
                ],
              },
            ],
            dispose: handle.dispose,
          };
        },
      },
    });
    let pi: PiSessionPort | undefined;
    const registry = new HostSessionRegistry({
      storageRoot: root,
      nativeSessionsRoot: join(root, "sessions"),
      readTitleSummarySettings: async () => ({ enabled: false }),
      capabilities: { listSubagents: async () => [], canPresentToolInteraction: () => route },
      createSession: async (input) => (pi = await create(input)),
    });
    session = await registry.create({ workspacePath: root });
    assert.equal(await pi!.setModel?.("mock", "image-model", "off"), true);
    const turn = () => pi!.prompt("Inspect").then(() => session!.waitTurn());
    const output = () => {
      const row = session!.projector
        .getSnapshot()
        .rows.window.filter((r) => r.kind === "toolCall")
        .at(-1);
      return row?.kind === "toolCall" && row.output;
    };
    await turn();
    assert.deepEqual(output(), { text: "regular" });
    await turn();
    assert.deepEqual(output(), { text: "not_granted" });
    access = "available";
    await turn();
    assert.deepEqual(output(), { text: "unsupported_route" });
    assert.equal(session.ui.snapshot().pending.length, 0);
    route = true;
    const waiting = Promise.withResolvers<string>();
    const off = session.onDeltas(() => {
      const p = session!.projector
        .getSnapshot()
        .pendingInteractions.find(
          (i) => i.payload.kind === "userInput" && i.payload.toolInteraction,
        );
      if (p) waiting.resolve(p.interactionId);
    });
    const active = turn();
    const id = await Promise.race([waiting.promise, active.then(() => undefined)]);
    off();
    assert.ok(id, JSON.stringify(output()));
    const mount = {
      workspaceKey: session.identity,
      sessionId: session.sessionId,
      pluginId,
      surfaceId: "answer",
      generation: "g",
      interactionId: id,
      instanceId: "host-page",
      attachmentId: "desktop",
      connectionGeneration: 1,
      isCurrent: () => true,
    };
    const token = session.ui.toolInteractions.review(id, mount, {
      status: "submitted",
      answers: [],
    });
    await session.ui.toolInteractions.confirm(id, mount, token);
    await active;
    assert.deepEqual(output(), { text: "submitted" });
    const entries = (await readFile(session.sessionFile, "utf8"))
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    assert.equal(
      entries.filter(
        (e) =>
          e.type === "custom" &&
          e.customType === "picode-tool-interaction-accepted-v1" &&
          e.data.interactionId === id,
      ).length,
      1,
    );
    access = "not_granted";
    await turn();
    assert.deepEqual(output(), { text: "regular" });
  },
);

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
      assert.deepEqual(
        statuses()
          .map(({ text }) => text)
          .sort(),
        ["before reload", "parallel"],
      );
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

it("freezes content against a submission key, reconciles ACK loss and rejects competing commands",async()=>{
 const {ToolInteractionCalls}=await import("./tool-interaction-calls.js");
 const scope={workspaceKey:"W",sessionId:"S",pluginId:"p",surfaceId:"form",generation:"g"};
 const calls=new ToolInteractionCalls(scope);let writes=0;
 const bound=calls.bind({...scope,toolCallId:"c",toolName:"inspect",authorize:()=>"available",record:async()=>{writes++;}},()=>{});
 const wait=bound.handle.request({version:1,title:"Review",fields:[{id:"x",label:"X",accepts:["text"]}]});
 const id=calls.pending()[0]!.interactionId;
 const mount={...scope,interactionId:id,instanceId:"P",attachmentId:"A",connectionGeneration:1,isCurrent:()=>true};
 const reviewed=calls.offer(id,mount,{status:"submitted",answers:[{fieldId:"x",text:"yes"}]},"key-A");
 assert.throws(()=>calls.settle(id,{...reviewed,digest:"0".repeat(64)}));
 await Promise.all([calls.settle(id,reviewed),calls.settle(id,reviewed)]);
 await calls.settle(id,reviewed);
 assert.throws(()=>calls.settle(id,{...reviewed,submissionKey:"key-B"}));
 assert.equal(writes,1);assert.equal((await wait).status,"submitted");bound.close();
});
