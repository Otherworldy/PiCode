import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SqliteSessionStore } from "@picode/adapters/storage";
import type { ProjectId, SessionId } from "@picode/contracts";
import { conversationInputIntentSchema } from "@picode/shared/picode-protocol-v4";
import { loadPersistentCommandFacts } from "../picode-protocol-v4/persistent-command-facts.js";
import type { HostSessionRegistry } from "@picode/pi-host";
import type { ZCodeProtocolAgentServerContext } from "./server-types.js";
import { createConversationV4Gateway } from "./v4-bridge.js";
import { V4InteractionRegistry } from "../picode-protocol-v4/interaction-registry.js";
import { reconcileHostedGoalInputs } from "./pi-goal-input-recovery.js";

async function fixture() {
  const base = process.platform === "win32" ? "D:/tmp" : tmpdir();
  await mkdir(base, { recursive: true });
  const root = await mkdtemp(join(base, "picode-goal-recovery-"));
  const store = new SqliteSessionStore({ dbPath: join(root, "sessions.db") });
  const sessionId = "goal-recovery-session" as SessionId;
  await store.createSession({
    id: sessionId,
    projectID: "fixture-project" as ProjectId,
    slug: "fixture",
    directory: root,
    title: "Fixture Goal",
    version: "1",
  });
  for (const sourceCommandId of ["persisted", "queued-only"]) {
    const intent = conversationInputIntentSchema.parse({
      sourceCommandId,
      queueItemId: `queue_${sourceCommandId}`,
      clientId: "desktop",
      kind: "sendGoalCommand",
      text: "Goal objective",
      initialInputText: "Goal objective\n<selection>details</selection>",
      attachments: [],
      delivery: { requested: "queue", admitted: "queue" },
      order: { admissionSeq: 1 },
      steer: { state: "notRequested" },
      dispatch: { state: "admitted" },
      admittedAt: 1,
    });
    await store.saveSessionInput!({
      id: intent.queueItemId,
      sessionID: sessionId,
      kind: intent.kind,
      delivery: "queue",
      payload: { text: intent.text, conversationInputIntent: intent },
    });
  }
  return {
    root,
    store,
    sessionId,
    async close() {
      store.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}

function persistedLine(clientId = "desktop", messageId = "pi-original-user") {
  return JSON.stringify({
    type: "message",
    id: messageId,
    message: { role: "user", picodeInput: { sourceCommandId: "persisted", clientId } },
  });
}

test("cold command query reconciles executed Goal before discarding only its volatile queue", async () => {
  const f = await fixture();
  try {
    await reconcileHostedGoalInputs({
      store: f.store,
      sessionId: f.sessionId,
      readJsonl: async () => persistedLine(),
    });
    await loadPersistentCommandFacts(f.store, f.sessionId, { discardAdmittedOnLoad: true });
    const persisted = await f.store.getSessionInputById!("queue_persisted");
    assert.equal(persisted?.status, "promoted");
    assert.equal(persisted?.promotedMessageID, "pi-original-user");
    const queued = await f.store.getSessionInputById!("queue_queued-only");
    assert.equal(queued?.status, "discarded");
    assert.equal(queued?.statusReason, "session_resumed");
    await reconcileHostedGoalInputs({
      store: f.store,
      sessionId: f.sessionId,
      readJsonl: async () => persistedLine(),
    });
    assert.equal(
      (await f.store.getSessionInputById!("queue_persisted"))?.promotedMessageID,
      "pi-original-user",
    );
    assert.deepEqual(await f.store.messages({ sessionID: f.sessionId }), []);
  } finally {
    await f.close();
  }
});

test("V4 cold commands/query reconciles before discarded lookup without opening a runtime", async () => {
  const f = await fixture();
  const sessionFile = join(f.root, "goal.jsonl");
  await writeFile(sessionFile, `${persistedLine()}\n`);
  let runtimeCreates = 0;
  const context: ZCodeProtocolAgentServerContext = {
    appRuntimePreferences: { modelIoFullRetentionEnabled: false, offPeakToolEnabled: false },
    deps: {
      sessionStore: f.store,
      createZCodeApp() {
        runtimeCreates++;
        throw new Error("read-only command query must not create a runtime");
      },
    },
    notify() {},
    async requestClient() {
      throw new Error("unexpected request");
    },
    sessions: new Map(),
    v4Interactions: new V4InteractionRegistry(),
    piHost: {
      async find() {
        return { sessionFile };
      },
      async create() {
        runtimeCreates++;
        throw new Error("unexpected create");
      },
    } as unknown as HostSessionRegistry,
  };
  const gateway = createConversationV4Gateway(context);
  try {
    const query = await gateway.queryCommands({
      commands: [
        { sessionId: f.sessionId, commandId: "persisted" },
        { sessionId: f.sessionId, commandId: "queued-only" },
      ],
    });
    const persisted = query.results[0]?.result;
    const queued = query.results[1]?.result;
    assert.notEqual(persisted, "unknown");
    assert.notEqual(queued, "unknown");
    assert.equal(typeof persisted === "object" ? persisted.status : null, "accepted");
    assert.equal(
      typeof queued === "object" ? queued.reasonCode : null,
      "fault.command.inputDiscardedOnRestart",
    );
    assert.equal(runtimeCreates, 0);
    assert.equal(context.sessions.size, 0);
  } finally {
    gateway.dispose();
    await f.close();
  }
});

test("cold fact loading preserves inputs when a live owner binds during its reads", async () => {
  const f = await fixture();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let live = false;
  const messages = f.store.messages.bind(f.store);
  f.store.messages = async (input) => {
    entered.resolve();
    await release.promise;
    return messages(input);
  };
  try {
    const loading = loadPersistentCommandFacts(f.store, f.sessionId, {
      discardAdmittedOnLoad: true,
      canDiscardAdmitted: () => !live,
    });
    await entered.promise;
    live = true;
    release.resolve();
    await loading;
    assert.ok(
      (await f.store.listSessionInputs!({ sessionID: f.sessionId })).every(
        (record) => record.status === "admitted",
      ),
    );
  } finally {
    release.resolve();
    await f.close();
  }
});

for (const [name, content] of [
  ["mismatched client", persistedLine("other-client")],
  [
    "duplicate command with different message",
    `${persistedLine()}\n${persistedLine("desktop", "pi-conflict")}`,
  ],
] as const) {
  test(`cold Goal recovery refuses ${name} without settling admitted facts`, async () => {
    const f = await fixture();
    try {
      await assert.rejects(
        reconcileHostedGoalInputs({
          store: f.store,
          sessionId: f.sessionId,
          readJsonl: async () => content,
        }),
        /inputIdentityMismatch/u,
      );
      assert.equal((await f.store.getSessionInputById!("queue_persisted"))?.status, "admitted");
    } finally {
      await f.close();
    }
  });
}
