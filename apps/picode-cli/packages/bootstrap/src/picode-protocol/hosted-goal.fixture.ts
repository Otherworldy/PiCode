import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqliteSessionStore } from "@picode/adapters/storage";
import { createInMemorySessionEventStore } from "@picode/contracts";
import { InMemoryWorkspaceHookPolicyProvider } from "@picode/core";
import { HostSessionRegistry, createSdkSessionFactory, type PiSessionPort } from "@picode/pi-host";
import { V4InteractionRegistry } from "../picode-protocol-v4/interaction-registry.js";
import { buildWorkspaceRef } from "./mapper.js";
import { bindHostedSession } from "./pi-session-record.js";
import type { ZCodeProtocolAgentServerContext } from "./server-types.js";
import { createConversationV4Gateway } from "./v4-bridge.js";

export async function hostedGoalFixture(
  options: { requestToolApproval?: boolean; delayInputText?: string } = {},
) {
  const tempRoot = process.platform === "win32" ? "D:/tmp" : tmpdir();
  await mkdir(tempRoot, { recursive: true });
  const root = await mkdtemp(join(tempRoot, "picode-goal-protocol-"));
  const store = new SqliteSessionStore({ dbPath: join(root, "session.db") });
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const prompts: string[] = [];
  const inputEntered = Promise.withResolvers<void>();
  const inputRelease = Promise.withResolvers<void>();
  const inputKey = `hosted-goal-input-${root}`;
  let modelRequests = 0;
  if (options.delayInputText !== undefined) {
    Reflect.set(globalThis, inputKey, { inputEntered, inputRelease });
    const extensions = join(root, ".pi", "extensions");
    await mkdir(extensions, { recursive: true });
    await writeFile(
      join(extensions, "delay-input.js"),
      `export default function(pi) {
        pi.on("input", async (event) => {
          if (event.text !== ${JSON.stringify(options.delayInputText)}) return;
          const state = globalThis[${JSON.stringify(inputKey)}];
          state.inputEntered.resolve();
          await state.inputRelease.promise;
          return { action: "continue" };
        });
      }`,
    );
  }
  const factory = createSdkSessionFactory({
    agentDir: join(root, "agent"),
    stream: async function* ({ signal }) {
      modelRequests += 1;
      entered.resolve();
      if (options.requestToolApproval) {
        yield {
          type: "tool_call",
          id: "goal-permission-read",
          name: "read",
          arguments: { path: "requirements.md" },
        };
        yield { type: "done" };
        return;
      }
      const aborted = Promise.withResolvers<void>();
      const abort = () => aborted.resolve();
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) abort();
      try {
        await Promise.race([release.promise, aborted.promise]);
      } finally {
        signal?.removeEventListener("abort", abort);
      }
      if (signal?.aborted) return;
      yield { type: "text", text: "The requested work is complete." };
      yield { type: "done" };
    },
  });
  let pi!: PiSessionPort;
  const registry = new HostSessionRegistry({
    storageRoot: join(root, "meta"),
    nativeSessionsRoot: join(root, "sessions"),
    loadExtensions: options.delayInputText !== undefined,
    createToolPermission: options.requestToolApproval
      ? (hosted) =>
          async ({ toolName, args }) =>
            (await hosted.requestConfirm(toolName, "Goal clear permission test", args))
              ? "allow"
              : "deny"
      : undefined,
    readTitleSummarySettings: async () => ({ enabled: false }),
    completeMemoryPrompt: async () => null,
    createSession: async (input) => {
      const session = await factory(input);
      pi = session;
      const prompt = session.prompt.bind(session);
      session.prompt = (text, options) => {
        prompts.push(text);
        return prompt(text, options);
      };
      return session;
    },
  });
  const context: ZCodeProtocolAgentServerContext = {
    appRuntimePreferences: { modelIoFullRetentionEnabled: false, offPeakToolEnabled: false },
    deps: {
      sessionStore: store,
      createZCodeApp() {
        throw new Error("Goal must use Pi Host, not a legacy runtime");
      },
      createSessionEventStore: () => createInMemorySessionEventStore(),
      workspaceHookPolicyProvider: new InMemoryWorkspaceHookPolicyProvider(),
    },
    notify() {},
    async requestClient() {
      throw new Error("Unexpected client request");
    },
    sessions: new Map(),
    v4Interactions: new V4InteractionRegistry(),
    piHost: registry,
  };
  const hosted = await registry.create({ workspacePath: root });
  const gateway = createConversationV4Gateway(context);
  context.v4Gateway = gateway;
  const record = await bindHostedSession(
    context,
    hosted,
    buildWorkspaceRef({ workspacePath: root }),
  );
  const attachmentPath = join(root, "requirements.md");
  await writeFile(attachmentPath, "Goal attachment evidence");
  return {
    root,
    get pi() {
      return pi;
    },
    store,
    hosted,
    gateway,
    registry,
    record,
    context,
    prompts,
    entered,
    release,
    inputEntered,
    inputRelease,
    get modelRequests() {
      return modelRequests;
    },
    attachment: {
      ref: attachmentPath,
      fileName: "requirements.md",
      mime: "text/markdown",
      bytes: 24,
    },
    async cas() {
      const subscribed = await gateway.subscribe({
        topic: `conversation/${hosted.sessionId}`,
        connectionId: `cas-${Date.now()}-${Math.random()}`,
        clientMode: "desktop-continuous",
      });
      const frame = subscribed.initialFrame;
      if (frame?.payload.kind !== "snapshot") throw new Error("Expected CAS snapshot");
      return {
        baseRevision: frame.payload.snapshot.revision,
        baseLogEpoch: frame.payload.snapshot.logEpoch,
      };
    },
    async close() {
      inputRelease.resolve();
      release.resolve();
      await registry.get(hosted.sessionId)?.abort();
      await registry.get(hosted.sessionId)?.dispose();
      Reflect.deleteProperty(globalThis, inputKey);
      gateway.dispose();
      await store.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}
