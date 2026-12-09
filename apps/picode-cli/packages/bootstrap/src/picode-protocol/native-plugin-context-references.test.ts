import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { resetPluginInstallViews, installLocalPlugin } from "@picode/adapters/plugins";
import { ConversationV4Gateway } from "../picode-protocol-v4/v4-gateway.js";
import { admittedPluginContexts } from "../picode-protocol-v4/plugin-context-admission.js";
import { PluginGuiHub } from "@picode/pi-host";
import { pluginContextCandidatesSchema, pluginContextPreviewSchema } from "@picode/shared";
import {
  NativePluginRuntimeAuthority,
  resolveHostPluginStorageRoot,
} from "./native-plugin-runtime-authority.js";
import { createProtocolNativePluginGui } from "./native-plugin-gui.js";

test("installed workspace and session providers negotiate independently; search/preview never create a Session", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "picode-ticket-provider-")),
    workspacePath = join(root, "work"),
    home = join(root, "home");
  const env = {
    HOME: home,
    USERPROFILE: home,
    ZCODE_DESKTOP_HOME_DIR: home,
    PI_CODING_AGENT_DIR: join(root, "agent"),
    ZCODE_STORAGE_DIR: join(root, "store"),
  };
  const storageRoot = resolveHostPluginStorageRoot({ env, workingDirectory: workspacePath });
  await Promise.all(
    [storageRoot, home, join(workspacePath, ".PiCode")].map((p) => mkdir(p, { recursive: true })),
  );
  const {
    installed: [record],
  } = await installLocalPlugin({
    path: fileURLToPath(new URL("../../../plugin-sdk/examples/context-tickets/", import.meta.url)),
    storageRoot,
  });
  const pluginId = record!.id;
  await writeFile(
    join(workspacePath, ".PiCode", "config.json"),
    JSON.stringify({ plugins: { enabledPlugins: { [pluginId]: true } } }),
  );
  const runtime = new NativePluginRuntimeAuthority({ env, storageRoot }),
    hub = new PluginGuiHub(),
    gui = createProtocolNativePluginGui({ getRuntime: () => runtime, getHub: () => hub });
  t.after(async () => {
    await runtime.dispose();
    gui.dispose();
    hub.dispose();
    await resetPluginInstallViews();
    await rm(root, { recursive: true, force: true });
  });
  const cid = "desktop";
  runtime.clientAttachments.attachClient({
    kind: "desktop",
    profile: "desktop-continuous",
    workspaceKey: workspacePath,
    attachmentId: cid + "#" + workspacePath,
    connectionGeneration: 1,
  });
  const req = async (op: Record<string, unknown>) => {
    const r = await gui.request({
      attachmentId: cid,
      clientKind: "desktop",
      connectionGeneration: 1,
      workspace: { workspacePath, workspaceKey: workspacePath },
      operation: { workspace: { workspacePath }, ...op },
    });
    assert.equal(r.status, "ok", JSON.stringify(r));
    return r.result;
  };
  const list = (sessionId?: string) =>
    req({ kind: "listContextProviders", format: 1, ...(sessionId ? { sessionId } : {}) });
  const before = t.mock.method(runtime, "openSessionScope");
  const old = await req({ kind: "listContributions" });
  assert.equal(old.status, "contributions");
  assert.deepEqual(old.contributions, []);
  const cold = await list();
  assert.equal(cold.status, "contributions");
  assert.deepEqual(
    cold.contributions.map((c) => c.contributionId),
    ["workspace-tickets"],
  );
  const viewId = cold.contributions[0]?.viewId;
  const query = async (input: Record<string, unknown>, opts: Record<string, unknown> = {}) => {
    const r = await req({
      kind: "queryContextReference",
      format: 1,
      pluginId,
      viewId,
      contributionId: "workspace-tickets",
      input,
      ...opts,
    });
    assert.equal(r.status, "contextReference");
    return r.response;
  };
  assert.deepEqual(await query({ step: "search", query: "42" }), {
    kind: "candidates",
    items: [{ id: "T-42", label: "Ticket 42", description: "Acceptance criteria" }],
  });
  const preview = await query({ step: "preview", id: "T-42" });
  assert.equal(preview.kind, "preview");
  assert.equal(preview.reference.preview.content, "Use the approved drawing.");
  assert.deepEqual(preview.reference.target, { scope: "workspace", workspaceKey: workspacePath });
  const point = {
    type: "createSession" as const,
    commandId: "confirm",
    clientId: "desktop-client",
    sessionId: null,
    text: "Review",
  };
  const ticket = preview.receipt,
    received: unknown[] = [];
  let inspections = 0;
  const gateway = new ConversationV4Gateway({
    sessionExists: () => true,
    emitWireFrame() {},
    verifyPluginContexts: async (envelope, tickets) => {
      inspections++;
      const p = envelope.payload as { firstInput: { text: string } };
      return gui.resolveContextReceipts(tickets, {
        ...point,
        commandId: envelope.commandId,
        text: p.firstInput.text,
        workspaceKey: workspacePath,
        first: true,
      });
    },
    executeCommand: async (envelope) => {
      received.push(admittedPluginContexts(envelope));
      return {
        type: "createSession",
        sessionId: "owned",
        firstInput: { delivery: "startNow", inputId: envelope.commandId },
      };
    },
  });
  try {
    const envelope = {
      ...point,
      issuedAt: 1,
      payload: {
        workspaceId: workspacePath,
        firstInput: { text: { format: "plugin-context-v1", text: point.text, receipts: [ticket] } },
      },
    };
    const forged = await gateway.handleCommand({ ...envelope, commandId: "no-handoff" });
    assert.equal(forged.reasonCode, "guard.pluginContextReselect");
    assert.deepEqual(received, []);
    const authorize = {
      kind: "authorizeContextInput" as const,
      ...point,
      receipts: [ticket],
      workspace: { workspacePath },
    };
    runtime.clientAttachments.attachClient({
      kind: "mobile",
      profile: "web-remote-replayable",
      workspaceKey: workspacePath,
      attachmentId: "phone#" + workspacePath,
      connectionGeneration: 1,
    });
    const auth = (client: string, channel: "contextInput" | "gui") =>
      gui.request(
        {
          attachmentId: client,
          clientKind: client === "phone" ? "mobile" : "desktop",
          connectionGeneration: 1,
          workspace: { workspacePath, workspaceKey: workspacePath },
          operation: authorize,
        },
        channel,
      );
    assert.equal((await auth("desktop", "gui")).status, "error");
    assert.deepEqual(await auth("phone", "contextInput"), {
      status: "ok",
      result: { status: "contextInputAuthorized", authorized: false },
    });
    assert.deepEqual(await auth("desktop", "contextInput"), {
      status: "ok",
      result: { status: "contextInputAuthorized", authorized: true },
    });
    const a = await gateway.handleCommand(envelope);
    assert.equal(a.status, "accepted", JSON.stringify(a));
    const b = await gateway.handleCommand(envelope);
    assert.equal(b.status, "duplicate");
    assert.equal(inspections, 2);
    assert.deepEqual(received, [[preview.reference]]);
  } finally {
    gateway.dispose();
  }
  assert.deepEqual(await query({ step: "preview", id: "T-42", version: "v1" }), {
    kind: "unavailable",
    reason: "changed",
  });
  assert.deepEqual(
    await query(
      { step: "search", query: "" },
      { contributionId: "session-tickets", sessionId: "cold" },
    ),
    { kind: "unavailable", reason: "unavailable" },
  );
  assert.equal(before.mock.callCount(), 0);
  const release = runtime.openSessionScope({
    workspacePath,
    workspaceKey: workspacePath,
    sessionId: "live",
  });
  const live = await list("live");
  assert.equal(live.status, "contributions");
  assert.equal(live.contributions.length, 2);
  assert.equal(
    (
      await query(
        { step: "search", query: "" },
        { contributionId: "session-tickets", sessionId: "live" },
      )
    ).kind,
    "candidates",
  );
  const sessionPreview = await query(
    { step: "preview", id: "T-42" },
    { contributionId: "session-tickets", sessionId: "live" },
  );
  const rotatePoint = {
    ...point,
    type: "sendText" as const,
    sessionId: "live",
    commandId: "rotate",
  };
  const handoff = () =>
    gui.request(
      {
        attachmentId: cid,
        clientKind: "desktop",
        connectionGeneration: 1,
        workspace: { workspacePath, workspaceKey: workspacePath },
        operation: {
          kind: "authorizeContextInput",
          ...rotatePoint,
          receipts: [sessionPreview.receipt],
          workspace: { workspacePath },
        },
      },
      "contextInput",
    );
  assert.equal((await handoff()).result.authorized, true);
  release?.();
  const releaseNew = runtime.openSessionScope({
    workspacePath,
    workspaceKey: workspacePath,
    sessionId: "live",
  });
  await assert.rejects(
    gui.resolveContextReceipts([sessionPreview.receipt], {
      ...rotatePoint,
      first: false,
      workspaceKey: workspacePath,
    }),
    { reasonCode: "guard.pluginContextReselect" },
  );
  releaseNew?.();
  assert.equal(
    (
      await query(
        { step: "preview", id: "T-42" },
        { contributionId: "session-tickets", sessionId: "live" },
      )
    ).kind,
    "unavailable",
  );
});

test("search cannot smuggle a preview, duplicate IDs, oversized content or unbounded metadata", () => {
  const item = { id: "1", label: "one" };
  for (const items of [
    [{ ...item, content: "too early" }],
    [item, item],
    Array.from({ length: 33 }, (_, i) => ({ ...item, id: String(i) })),
  ])
    assert.equal(pluginContextCandidatesSchema.safeParse({ items }).success, false);
  assert.equal(
    pluginContextPreviewSchema.safeParse({ ...item, version: "v", content: "字".repeat(3000) })
      .success,
    false,
  );
});
