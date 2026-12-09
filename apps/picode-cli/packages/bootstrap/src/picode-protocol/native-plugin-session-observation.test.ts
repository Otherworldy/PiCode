import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { stageObservationZip } from "../../test/stage-observation-zip.js";
import {
  resetPluginInstallViews,
} from "@picode/adapters/plugins";
import {
  type SessionId,
  type SessionInfo,
} from "@picode/contracts";
import { InMemoryWorkspaceHookPolicyProvider } from "@picode/core";
import { createSdkSessionFactory, HostSessionRegistry, PluginGuiHub } from "@picode/pi-host";
import { V4InteractionRegistry } from "../picode-protocol-v4/interaction-registry.js";
import { bindHostedSession } from "./pi-session-record.js";
import type { ZCodeProtocolAgentServerContext } from "./server-types.js";
import { dispatchNativePluginHistory } from "../picode-protocol-v4/native-plugin-history-dispatch.js";
import { sessionStatusSource } from "./native-plugin-session-status.js";
import { createProtocolNativePluginGui } from "./native-plugin-gui.js";
import { createProtocolNativePluginPage } from "./native-plugin-page.js";
import { createNativePluginHistoryUpdates } from "./native-plugin-history-updates.js";
import {
  NativePluginRuntimeAuthority,
  resolveHostPluginStorageRoot,
} from "./native-plugin-runtime-authority.js";

test(
  "a registered ZIP sidebar follows Pi JSONL commits and re-queries missed history on a new paired attachment",
  { timeout: 45000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "picode-history-sidepane-"));
    t.after(async () => {
      await resetPluginInstallViews();
      await rm(root, { recursive: true, force: true });
    });
    const workspacePath = join(root, "work"),
      home = join(root, "home");
    const workspace = { workspacePath, workspaceKey: workspacePath };
    const env = {
      HOME: home,
      USERPROFILE: home,
      ZCODE_DESKTOP_HOME_DIR: home,
      PI_CODING_AGENT_DIR: join(root, "agent"),
      ZCODE_STORAGE_DIR: join(root, "store"),
    };
    const storageRoot = resolveHostPluginStorageRoot({ env, workingDirectory: workspacePath });
    await Promise.all(
      [home, join(workspacePath, ".PiCode"), storageRoot].map((path) =>
        mkdir(path, { recursive: true }),
      ),
    );
    const pluginId = await stageObservationZip(root, workspacePath, storageRoot);
    const runtime = new NativePluginRuntimeAuthority({ env, storageRoot });
    const hub = new PluginGuiHub();
    const finish = Promise.withResolvers<void>();
    const registry = new HostSessionRegistry({
      storageRoot: join(root, "meta"),
      nativeSessionsRoot: join(root, "sessions"),
      loadExtensions: false,
      readTitleSummarySettings: async () => ({ enabled: false }),
      createSession: createSdkSessionFactory({
        agentDir: env.PI_CODING_AGENT_DIR,
        stream: async function* () {
          yield { type: "text", text: "assistant answer" };
          await finish.promise;
          yield { type: "done" };
        },
      }),
    });
    const sessions: ZCodeProtocolAgentServerContext["sessions"] = new Map();
    const changes = createNativePluginHistoryUpdates({
      authority: runtime.authority,
      activeSession: (id) => sessions.get(id)?.workspace,
    });
    const context: ZCodeProtocolAgentServerContext = {
      appRuntimePreferences: { modelIoFullRetentionEnabled: false, offPeakToolEnabled: false },
      deps: {
        createZCodeApp() {
          throw new Error("No legacy runtime");
        },
        workspaceHookPolicyProvider: new InMemoryWorkspaceHookPolicyProvider(),
      },
      notify() {},
      async requestClient() {
        throw new Error("No client calls");
      },
      sessions,
      piHost: registry,
      nativePluginHistoryUpdates: changes,
      v4Interactions: new V4InteractionRegistry(),
    };
    const a = await registry.create({ workspacePath }),
      b = await registry.create({ workspacePath });
    const one = a.sessionId,
      two = b.sessionId;
    const retained: string[] = [],
      reads: string[] = [];
    const source = {
      async getSession(id: SessionId) {
        const record = sessions.get(id);
        return record
          ? ({
              id,
              directory: record.workspace.workspacePath,
              title: id,
              slug: id,
              time: { created: 1, updated: 2 },
            } as SessionInfo)
          : null;
      },
      async messages() {
        return [];
      }, // Native Pi sessions read their scoped JSONL, not legacy messages.
    };
    const gui = createProtocolNativePluginGui({
      getRuntime: () => runtime,
      getHub: () => hub,
      runnerPorts: {
        sessionStatus: (key, id) => sessionStatusSource(sessions, key, id),
        readSessionHistory: async (binding, payload, signal) => {
          reads.push(binding.attachment.attachmentId + ":" + binding.scope.sessionId);
          return dispatchNativePluginHistory(
            {
              binding,
              authority: runtime.authority,
              source,
              signal,
              readPiHistory: registry.readScopedSessionHistory.bind(registry),
            },
            payload,
          );
        },
        historyUpdates: {
          retain: async (input) => {
            const lease = await changes.retain(input);
            if (lease) retained.push(input.binding.scope.sessionId!);
            return lease;
          },
        },
      },
    });
    const pages = createProtocolNativePluginPage(() => runtime, {
      inspectRunnerAction: gui.inspectRunnerAction,
    });
    const event = async (
      sessionId: string,
      generation = 1,
      clientKind: "desktop" | "mobile" = "desktop",
    ) => {
      const owner = {
        connectionAttachmentId: clientKind,
        connectionGeneration: generation,
        workspace: { workspacePath },
      };
      const opened = await pages.request({
        ...owner,
        kind: "open",
        pluginId,
        contributionId: "history",
        sessionId,
      });
      assert.equal(opened.status, "opened");
      return (eventId = "session.history.changed") =>
        pages.queryApi({
          ...owner,
          kind: "queryApi",
          instanceId: opened.instance.instanceId,
          query: { kind: "event", id: eventId, versions: [1] },
        }).availability;
    };
    const attach = (kind: "desktop" | "mobile", generation: number) =>
      runtime.clientAttachments.attachClient({
        workspaceKey: workspacePath,
        attachmentId: kind + "#" + workspacePath,
        connectionGeneration: generation,
        kind,
        profile: kind === "desktop" ? "desktop-continuous" : "web-remote-replayable",
      });
    const observe = async (
      kind: "desktop" | "mobile",
      sessionId: string,
      mountId: string,
      action: "retain" | "release",
      generation = 1,
    ) => {
      const reply = await gui.request(
        {
          attachmentId: kind,
          connectionGeneration: generation,
          clientKind: kind,
          workspace,
          operation: {
            kind: "observeSessionSurface",
            workspace: { workspacePath },
            pluginId,
            sessionId,
            contributionId: "history",
            viewId: runtime.generationSnapshot(pluginId, workspacePath)!.viewId,
            mountId,
            action,
          },
        },
        "observation",
      );
      assert.equal(reply.status, "ok");
      assert.equal(reply.result.status, "sessionObservation");
      return reply.result.active;
    };
    let command = 0;
    const state = async (
      kind: "desktop" | "mobile",
      sessionId: string,
      generation = 1,
      method = "state",
    ) => {
      const reply = await gui.request({
        attachmentId: kind,
        connectionGeneration: generation,
        clientKind: kind,
        workspace,
        operation: {
          kind: "call",
          workspace: { workspacePath },
          pluginId,
          sessionId,
          commandId: "call-" + ++command,
          method,
          frozenContext: { surfaceId: "history" },
        },
      });
      assert.equal(reply.status, "ok");
      assert.equal(reply.result.status, "called");
      assert.equal(reply.result.outcome, "ok");
      return reply.result.data;
    };
    const submit = (hosted: typeof a, text: string) =>
      hosted.bridge.admitSend({
        text,
        commandId: "submit-" + text,
        clientId: "test",
        delivery: "startNow",
        streaming: false,
      });
    try {
      attach("desktop", 1);
      attach("mobile", 1);
      for (const hosted of [a, b]) {
        await bindHostedSession(context, hosted, workspace);
        runtime.openSessionScope({ ...workspace, sessionId: hosted.sessionId, reason: "open" });
      }
      await runtime.prepare(workspace);
      const inspect = await event(one),
        cold = await event("cold");
      const noRead = createProtocolNativePluginGui({
        getRuntime: () => runtime,
        getHub: () => hub,
        runnerPorts: { historyUpdates: changes },
      });
      try {
        const prepare = t.mock.method(runtime, "prepare");
        const mint = t.mock.method(runtime, "issueBinding");
        const op = {
          kind: "observeSessionSurface",
          action: "retain",
          workspace: { workspacePath },
          sessionId: one,
          pluginId,
          contributionId: "history",
          viewId: runtime.generationSnapshot(pluginId, workspacePath)!.viewId,
          mountId: "no-reader",
        };
        assert.deepEqual(
          await noRead.request(
            {
              attachmentId: "desktop",
              connectionGeneration: 1,
              clientKind: "desktop",
              workspace,
              operation: op,
            },
            "observation",
          ),
          {
            status: "ok",
            result: { status: "sessionObservation", active: false },
          },
        );
        assert.equal(prepare.mock.callCount(), 0);
        assert.equal(mint.mock.callCount(), 0);
        mint.mock.restore();
        prepare.mock.restore();
      } finally {
        noRead.dispose();
      }
      assert.deepEqual(cold(), { status: "missing_target", version: 1 });
      assert.equal(await observe("desktop", "cold", "cold-only", "retain"), false);
      assert.deepEqual(retained, []);
      assert.deepEqual(
        await Promise.all([
          observe("desktop", one, "mount-1", "retain"),
          observe("desktop", one, "mount-2", "retain"),
        ]),
        [true, true],
      );
      assert.equal(await observe("mobile", two, "mount-3", "retain"), true);
      await observe("desktop", one, "mount-1", "release");
      assert.deepEqual(inspect(), { status: "available", version: 1 });
      assert.deepEqual(retained, [one, two]);
      assert.deepEqual(inspect("session.status.changed"), { status: "available", version: 1 });
      assert.deepEqual(await state("desktop", one, 1, "readStatus"), {state:"idle"});
      await submit(a, "first question");
      assert.equal(await state("desktop", one, 1, "waitForStatus"), 1);
      assert.deepEqual(await state("desktop", one, 1, "readStatus"), {state:"busy"});
      assert.deepEqual(await state("mobile", two, 1, "readStatus"), {state:"idle"});
      const snapshot = await state("desktop", one, 1, "waitForHistory");
      assert.match(await readFile(a.sessionFile, "utf8"), /first question/);
      assert.deepEqual(snapshot, {
        sequence: 1,
        payload: { revision: 1 },
        messages: ["first question"],
      });
      assert.equal(await state("mobile", two), null);
      assert.deepEqual(reads, ["desktop#" + workspacePath + ":" + one]);
      assert.equal(
        runtime.authority.readLease({
          kind: "session",
          workspaceKey: workspacePath,
          sessionId: "cold",
        }),
        undefined,
      );
      await observe("desktop", one, "mount-2", "release");
      assert.deepEqual(inspect(), { status: "unsupported_route", version: 1 });
      assert.deepEqual(inspect("session.status.changed"), {status:"unsupported_route", version:1});
      finish.resolve();
      await a.waitTurn();
      const before = await event(two, 1, "mobile");
      runtime.clientAttachments.detachClient("mobile#" + workspacePath, 1);
      assert.deepEqual(before(), { status: "stale_binding" });
      await submit(b, "while offline");
      await b.waitTurn();
      assert.match(await readFile(b.sessionFile, "utf8"), /while offline/);
      attach("mobile", 2);
      assert.equal(await observe("mobile", two, "reconnected", "retain", 2), true);
      assert.equal(await state("mobile", two, 2), null); // No invented commit or missed-event replay.
      assert.deepEqual(await state("mobile", two, 2, "refreshHistory"), [
        "while offline",
        "assistant answer",
      ]);
      assert.deepEqual(reads, [
        "desktop#" + workspacePath + ":" + one,
        "mobile#" + workspacePath + ":" + two,
      ]);
      assert.deepEqual(retained, [one, two, two]);
      const reconnected = await event(two, 2, "mobile");
      await observe("mobile", two, "reconnected", "release", 2);
      assert.deepEqual(reconnected(), { status: "unsupported_route", version: 1 });
      assert.equal(await observe("mobile", two, "replace-without-detach", "retain", 2), true);
      attach("mobile", 3); // The replacement is authoritative even when the old detach never arrived.
      assert.deepEqual(reconnected(), { status: "stale_binding" });
      assert.deepEqual((await event(two, 3, "mobile"))(), {
        status: "unsupported_route",
        version: 1,
      });
    } finally {
      finish.resolve();
      for (const record of sessions.values()) record.unsubscribe?.();
      changes.dispose();
      await pages.dispose();
      await runtime.dispose();
      gui.dispose();
      hub.dispose();
      await Promise.all([a.dispose(), b.dispose()]);
    }
  },
);
