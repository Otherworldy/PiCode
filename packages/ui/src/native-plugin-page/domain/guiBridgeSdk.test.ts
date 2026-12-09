import { connectPage, type PluginPageEvent } from "@picode/plugin-sdk/page";
import { Emitter } from "@picode/rpc";
import type {
  ZCodeNativePluginGuiEvent,
  ZCodeNativePluginGuiResult,
  ZCodeNativePluginGuiTarget,
} from "@picode/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { NativePluginPageGuiBridgeConfig } from "../contract.js";
import {AnswerDraft} from "./toolAnswerDraft.js";
import {answerPageAction} from "./guiBridgeInteraction.js";
import { createNativePluginPageChannel } from "./channel.js";
import { createNativePluginPageGuiBridge } from "./guiBridge.js";

const token = "t".repeat(43);
const workspace = { workspacePath: "/work", workspaceIdentity: "work-a" };
const cleanup: (() => void)[] = [];

afterEach(() => {
  for (const dispose of cleanup.splice(0)) dispose();
  vi.unstubAllGlobals();
});

type Packet = { sequence: number; workspaceKey: string; event: ZCodeNativePluginGuiEvent };
type Request = (op: ZCodeNativePluginGuiTarget) => Promise<ZCodeNativePluginGuiResult>;

function frame(instanceId: string, handshake: (message: unknown, port: MessagePort) => void) {
  const doc = Object.assign(new EventTarget(), {
    location: { pathname: `/page/1/${instanceId}/${token}/ui/index.html` },
    parent: {
      postMessage: (data: unknown, _origin: string, ports: MessagePort[]) =>
        handshake(data, ports[0]!),
    },
  });
  vi.stubGlobal("window", doc);
  return doc;
}

function mount(id: string, surfaceId: string, events: Emitter<Packet>, request: Request, queryApi?: NativePluginPageGuiBridgeConfig["queryApi"], interaction?: NativePluginPageGuiBridgeConfig["interaction"]) {
  const binding = {
    pluginId: "demo",
    contributionId: surfaceId,
    installGeneration: 1,
    scopeKey: "work-a",
    instanceId: id,
  };
  const channel = createNativePluginPageChannel({ token, binding });
  const bridge = createNativePluginPageGuiBridge({
    binding,
    channel,
    config: {
      workspace,
      surfaceId,
      sessionId: "session-a",
      queryApi, interaction,
      service: { request, onGuiEvent: () => events.event },
    },
  });
  cleanup.push(bridge.dispose);
  const doc = frame(id, (data, port) => {
    const result = channel.accept({
      expectedSource: doc,
      event: { source: doc, origin: "null", data },
    });
    expect(result.accepted).toBe(true);
    bridge.adoptPort(port);
  });
  const messages: PluginPageEvent[] = [];
  bridge.pushAppearance({ theme: "light", locale: "en" });
  const opened = connectPage({ onEvent: (event) => messages.push(event), timeoutMs: 1500 });
  return { opened, messages, bridge, doc };
}

const stream = { streamId: "log", watermark: "wm_42", reset: true, text: "bounded tail" };

function snapshot(
  op: Extract<ZCodeNativePluginGuiTarget, { kind: "subscribeSurface" }>,
): ZCodeNativePluginGuiResult {
  return {
    status: "surfaceState",
    pluginId: op.pluginId,
    surfaceId: op.surfaceId,
    stateRevision: 2,
    state: op.surfaceId,
    streams: [stream],
    pendingInteractions: [],
  };
}

describe("published page SDK with the native GUI bridge", () => {
  it("isolates two calls on the same answer surface, freezes reviewed fields and never dispatches a generic confirm",async()=>{
    const bus=new Emitter<Packet>(), request=vi.fn<Request>();
    const open=(id:string)=>{
      const draft=new AnswerDraft({version:1,title:"Evidence",fields:[{id:"note",label:"Note",accepts:["text"]}]});
      const hosted=mount(id,"evidence",bus,request,undefined,(action)=>answerPageAction(draft,action,()=>false,async()=>{draft.freeze(false);return true;}));
      return hosted.opened;
    };
    const [a,b]=await Promise.all([open("first"),open("second")]);
    await a.interaction.setField({fieldId:"note",text:"one"});await b.interaction.setField({fieldId:"note",text:"two"});
    expect(await a.interaction.review()).toEqual({kind:"ok"});
    expect(await a.interaction.setField({fieldId:"note",text:"changed"})).toEqual({kind:"unavailable",code:"frozen"});
    expect(await a.interaction.read()).toMatchObject({kind:"draft",fields:[{text:"one"}]});
    expect(await b.interaction.read()).toMatchObject({kind:"draft",fields:[{text:"two"}]});
    await expect(a.call("resolveInteraction",{trusted:true})).rejects.toMatchObject({code:"unsupported_route"});
    expect(request).not.toHaveBeenCalled();
    a.dispose();await expect(a.interaction.read()).rejects.toMatchObject({code:"disconnected"});b.dispose();
  });

  it("answers queries using only the bound page inspector, never the action dispatch", async () => {
    const bus = new Emitter<Packet>();
    const request: Request = async op => {
      if (op.kind === "subscribeSurface") return snapshot(op);
      expect(op.kind).toBe("unsubscribeSurface");
      return { status: "unsubscribed" };
    };
    const inspect = vi.fn(async () => ({ status: "missing_target" as const, version: 1 }));
    const client = await mount("observable", "board", bus, request, inspect).opened;
    const query = { kind: "capability" as const, id: "session.read", versions: [1] };
    expect(await client.queryApi(query)).toEqual({ status: "missing_target", version: 1 });
    expect(inspect).toHaveBeenCalledExactlyOnceWith(query);
    const legacy = await mount("legacy-query", "board", bus, request).opened;
    expect(await legacy.queryApi(query)).toEqual({ status: "unsupported_host" });
    client.dispose(); legacy.dispose();
  });

  it("isolates surface state and out-of-order replies but shares scoped logs", async () => {
    const bus = new Emitter<Packet>();
    const replies = new Map<string, () => void>();
    const request: Request = async (op) => {
      if (op.kind === "subscribeSurface") return snapshot(op);
      if (op.kind === "call")
        return new Promise((resolve) => {
          expect(op.workspace).toEqual(workspace);
          expect(op.sessionId).toBe("session-a");
          replies.set(op.method, () =>
            resolve({ status: "called", commandId: op.commandId, outcome: "ok", data: op.method }),
          );
        });
      return { status: "unsubscribed" };
    };
    const a = mount("page-a", "review", bus, request);
    const b = mount("page-b", "notes", bus, request);
    const [first, second] = await Promise.all([a.opened, b.opened]);
    expect(first.state.value).toBe("review");
    expect(second.state.value).toBe("notes");
    expect(first.appearance).toEqual({ theme: "light", locale: "en" });
    for (const side of [a, b]) expect(side.messages).toContainEqual({ type: "stream", ...stream });

    const pending = [first.call("one"), first.call("two"), second.call("three")];
    await vi.waitFor(() => expect(replies.size).toBe(3));
    for (const method of ["three", "two", "one"]) replies.get(method)!();
    expect(await Promise.all(pending)).toEqual(["one", "two", "three"]);

    let sequence = 0;
    const fire = (event: ZCodeNativePluginGuiEvent) =>
      bus.fire({ sequence: ++sequence, workspaceKey: "work-a", event });
    fire({
      type: "state",
      pluginId: "demo",
      sessionId: "session-a",
      surfaceId: "review",
      stateRevision: 3,
      state: "new",
    });
    fire({
      type: "stream",
      pluginId: "demo",
      sessionId: "session-a",
      streamId: "log",
      watermark: "wm_43",
      reset: false,
      chunk: "next",
    });
    fire({
      type: "stream",
      pluginId: "demo",
      sessionId: "other",
      streamId: "log",
      watermark: "wm_44",
      reset: false,
      chunk: "other",
    });
    a.bridge.pushAppearance({ theme: "dark", locale: "zh-CN" });
    await vi.waitFor(() => expect(first.appearance?.theme).toBe("dark"));
    expect(first.state.value).toBe("new");
    expect(second.state.value).toBe("notes");
    expect(second.appearance?.theme).toBe("light");
    for (const side of [a, b]) {
      await vi.waitFor(() =>
        expect(side.messages).toContainEqual({
          type: "stream",
          streamId: "log",
          watermark: "wm_43",
          reset: false,
          text: "next",
        }),
      );
      expect(side.messages).not.toContainEqual(expect.objectContaining({ text: "other" }));
    }
  });

  it("keeps action IDs unique if the Host reuses a page asset instance for two documents", async () => {
    const bus = new Emitter<Packet>();
    const ids = new Set<string>();
    const request: Request = async (op) => {
      if (op.kind === "subscribeSurface") return snapshot(op);
      if (op.kind === "call") {
        ids.add(op.commandId);
        return { status: "called", commandId: op.commandId, outcome: "ok" };
      }
      return { status: "unsubscribed" };
    };
    const [a, b] = await Promise.all([
      mount("same-asset", "board", bus, request).opened,
      mount("same-asset", "board", bus, request).opened,
    ]);
    await Promise.all([a.call("save"), b.call("save")]);
    expect(ids.size).toBe(2);
    a.dispose();
    b.dispose();
  });

  it("uses the existing job frames, propagates host decisions and settles pending calls on disconnect", async () => {
    const bus = new Emitter<Packet>();
    const job = {
      jobId: "j1",
      pluginId: "demo",
      method: "build",
      status: "running",
      updatedAt: 1,
    } as const;
    const ops: string[] = [];
    const page = mount("job-page", "board", bus, async (op) => {
      ops.push(op.kind);
      if (op.kind === "subscribeSurface") return snapshot(op);
      if (op.kind === "startJob" || op.kind === "getJob") return { status: "jobState", job };
      if (op.kind === "cancelJob")
        return { status: "jobState", job: { ...job, status: "cancelled" } };
      if (op.kind === "call" && op.method === "denied")
        return {
          status: "called",
          commandId: op.commandId,
          outcome: "rejected",
          code: "capability_not_granted",
        };
      if (op.kind === "call") return new Promise(() => {});
      return { status: "unsubscribed" };
    });
    const client = await page.opened;
    expect(await client.startJob("build")).toEqual(job);
    expect(await client.getJob("j1")).toEqual(job);
    expect((await client.cancelJob("j1")).status).toBe("cancelled");
    bus.fire({
      sequence: 1,
      workspaceKey: "work-a",
      event: {
        type: "jobUpdated",
        pluginId: "demo",
        sessionId: "session-a",
        workspaceKey: "work-a",
        job: { ...job, status: "completed" },
      },
    });
    await vi.waitFor(() =>
      expect(page.messages).toContainEqual({ type: "job", job: { ...job, status: "completed" } }),
    );
    await expect(client.call("denied")).rejects.toMatchObject({ code: "capability_not_granted" });
    const pending = expect(client.call("waiting")).rejects.toMatchObject({ code: "disconnected" });
    await vi.waitFor(() => expect(ops.filter((k) => k === "call")).toHaveLength(2));
    page.bridge.dispose();
    await pending;
    client.dispose();
    client.dispose();
    await expect(client.getJob("j1")).rejects.toMatchObject({ code: "disconnected" });
  });

  it("releases a closed page once, opens a fresh instance and does not replay the previous action", async () => {
    const bus = new Emitter<Packet>();
    const ops: string[] = [];
    let finish: (() => void) | undefined;
    const request: Request = async (op) => {
      ops.push(op.kind);
      if (op.kind === "subscribeSurface") return snapshot(op);
      if (op.kind === "call")
        return new Promise((resolve) => {
          finish = () =>
            resolve({ status: "called", commandId: op.commandId, outcome: "ok", data: "late" });
        });
      return { status: "unsubscribed" };
    };
    const old = mount("first-open", "board", bus, request);
    const client = await old.opened;
    const pending = expect(client.call("write")).rejects.toMatchObject({ code: "disconnected" });
    await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
    old.doc.dispatchEvent(new Event("pagehide"));
    client.dispose();
    await pending;
    await vi.waitFor(() => expect(ops.filter((op) => op === "unsubscribeSurface")).toHaveLength(1));
    const fresh = mount("reopen", "board", bus, request);
    const reopened = await fresh.opened;
    finish!();
    expect(reopened.state.value).toBe("board");
    expect(ops.filter((op) => op === "call")).toHaveLength(1);
    reopened.dispose();
  });

  it("reports a missing handshake without a fallback; abort also releases a pending connection", async () => {
    const quietHost = (_ready: unknown, port: MessagePort) => {
      cleanup.push(() => port.close());
    };
    frame("no-gui", quietHost);
    await expect(connectPage({ timeoutMs: 50 })).rejects.toMatchObject({
      code: "connection_timeout",
    });
    frame("abort", quietHost);
    const abort = new AbortController();
    const opened = connectPage({ signal: abort.signal });
    abort.abort();
    await expect(opened).rejects.toMatchObject({ code: "disconnected" });
  });

  it("does not send unsupported jobs to an older bridge or replay a timed-out call", async () => {
    const sent: string[] = [];
    frame("legacy", (_ready, port) => {
      cleanup.push(() => port.close());
      port.onmessage = ({ data }) => {
        sent.push(data.type);
        if (data.type === "guiSubscribe") {
          expect(data.sinceStreamWatermark).toBe("wm_before");
          port.postMessage({
            ...data,
            type: "guiState",
            surfaceId: "pane",
            stateRevision: 0,
            state: null,
            streams: [],
          });
        }
      };
    });
    const client = await connectPage({ sinceStreamWatermark: "wm_before", timeoutMs: 150 });
    await expect(client.startJob("build")).rejects.toMatchObject({ code: "unsupported" });
    await expect(client.call("save")).rejects.toMatchObject({ code: "request_timeout" });
    client.dispose();
    expect(sent).toEqual(["guiSubscribe", "guiCall"]);
  });
});
