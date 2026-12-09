import {
  NATIVE_PLUGIN_PAGE_PROTOCOL, NATIVE_PLUGIN_PAGE_PROTOCOL_VERSION, PluginPageError,
  isJob, isRecord, isRevision, streamEvent,
  type ConnectPageOptions, type PluginPageAppearance, type PluginPageConnection,
  type PluginPageJob, type PluginPageState, type PluginResourceResult,
} from "./protocol.js";

export {
  NATIVE_PLUGIN_PAGE_PROTOCOL, NATIVE_PLUGIN_PAGE_PROTOCOL_VERSION, PluginPageError,
  type ConnectPageOptions, type PluginPageAppearance, type PluginPageConnection, type PluginPageEvent,
  type InteractionPageAction,type InteractionPageResponse,type FieldDraft,type PluginResourceSelection,type PluginResourceUse,type PluginResourceResult,type PluginPageJob, type PluginPageJson, type PluginPageParams, type PluginPageState,
} from "./protocol.js";

import {isToolInteractionRequest} from "../tool-interaction.js";
import { readApiAvailability, validApiQuery } from "./availability.js";
export type { PluginApiAvailability, PluginApiQuery } from "./availability.js";
export { PLUGIN_TOOL_INTERACTION_RESPOND, PLUGIN_TOOL_INTERACTION_IMAGES } from "../tool-interaction-ids.js";

const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_TIMEOUT_MS = 2_147_483_647;
const MAX_PENDING = 64;
const usedDocuments = new WeakSet<Window>();

function readEnvelope(pathname: string) {
  const match = /^\/page\/[1-9]\d{0,8}\/([^/]+)\/([A-Za-z0-9_-]{43})\/.+/u.exec(pathname);
  if (match) {
    try {
      const instanceId = decodeURIComponent(match[1]!);
      if (instanceId && !/[\\/]/u.test(instanceId)) {
        return { protocol: NATIVE_PLUGIN_PAGE_PROTOCOL, version: NATIVE_PLUGIN_PAGE_PROTOCOL_VERSION,
          instanceId, channel: match[2]! };
      }
    } catch { /* Invalid URL encoding. */ }
  }
  throw new PluginPageError("invalid_page", "Expected a Host-issued isolated page URL");
}

const disconnected = () => new PluginPageError("disconnected", "The plugin page connection is closed");
const invalidReply = () => new PluginPageError("invalid_response", "Invalid plugin page response");

function hostError(reply: Record<string, unknown>): PluginPageError {
  const code = typeof reply.code === "string" ? reply.code : reply.outcome === "rejected" ? "rejected" : "host_error";
  return new PluginPageError(code, typeof reply.message === "string" ? reply.message : code);
}

/**
 * Bind once per document. Resolves on the Host's first surface snapshot; no action is replayed.
 * Only the parent handshake uses Window messaging. All subsequent traffic uses the adopted port.
 */
export async function connectPage(options: ConnectPageOptions = {}): Promise<PluginPageConnection> {
  if (typeof window === "undefined" || window.parent === window || typeof MessageChannel === "undefined") {
    throw new PluginPageError("unsupported", "A PiCode isolated page and MessageChannel are required");
  }
  const doc = window;
  const envelope = readEnvelope(doc.location.pathname);
  const { signal, onEvent, sinceStreamWatermark } = options;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_TIMEOUT_MS) {
    throw new RangeError("timeoutMs must be a positive timer interval");
  }
  if (sinceStreamWatermark !== undefined && !/^[A-Za-z0-9_-]{1,128}$/u.test(sinceStreamWatermark)) {
    throw new PluginPageError("invalid_cursor", "Invalid stream watermark");
  }
  if (signal?.aborted) throw disconnected();
  if (usedDocuments.has(doc)) throw new PluginPageError("already_connected", "A page can only transfer its GUI port once");
  if (typeof globalThis.crypto?.getRandomValues !== "function") {
    throw new PluginPageError("unsupported", "Secure random page request IDs are unavailable");
  }
  // 同一资源实例可供多个文档复用；Host 按附件和 commandId 去重，不能只用实例 ID 加序号。
  const nonce = Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, "0")).join("");
  const { port1: port, port2: peer } = new MessageChannel();
  usedDocuments.add(doc);

  return new Promise<PluginPageConnection>((resolve, reject) => {
    let closed = false;
    let connected = false;
    let jobs = false;
    let canQuery = false, canResources=false, canInteract=false;
    let state: PluginPageState | undefined;
    let appearance: PluginPageAppearance | undefined;
    let sequence = 0;
    const pending = new Map<string, {
      resultType: string;
      settle(reply: Record<string, unknown>): void;
      fail(error: PluginPageError): void;
    }>();
    const timer = setTimeout(() => close(new PluginPageError("connection_timeout", "No surface snapshot received")), timeoutMs);

    function dispose() { close(disconnected()); }
    function close(error: PluginPageError) {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      doc.removeEventListener("pagehide", dispose);
      signal?.removeEventListener("abort", dispose);
      port.removeEventListener("close", dispose);
      port.onmessage = null;
      port.onmessageerror = null;
      port.close();
      for (const entry of pending.values()) entry.fail(error);
      if (!connected) reject(error);
    }

    function send(type: string, fields: Record<string, unknown>) {
      port.postMessage({ ...envelope, type, ...fields });
    }

    function request(type: string, fields: Record<string, unknown>): Promise<Record<string, unknown>> {
      if (closed) return Promise.reject(disconnected());
      if (type !== "guiCall" && type !== "guiQueryApi" && type!=="guiResource" && type!=="guiInteraction" && !jobs) return Promise.reject(new PluginPageError("unsupported", "This page bridge did not advertise jobs"));
      if (pending.size >= MAX_PENDING) return Promise.reject(new PluginPageError("too_many_requests", "Too many pending page requests"));
      const requestId = `page:${nonce}:${++sequence}`;
      return new Promise((yes, no) => {
        const release = () => { clearTimeout(deadline); pending.delete(requestId); };
        const fail = (err: unknown) => { release(); no(err); };
        // A missing receipt never proves that a write did not execute.
        const deadline = setTimeout(() => fail(new PluginPageError("request_timeout", "No receipt; execution outcome is unknown")), timeoutMs);
        pending.set(requestId, {
          resultType: type==="guiInteraction"?"guiInteractionResult":type==="guiResource"?"guiResourceResult":type === "guiQueryApi" ? "guiQueryApiResult" : type === "guiCall" ? "guiCallResult" : "guiJobResult",
          settle: reply => { release(); yes(reply); }, fail,
        });
        try { send(type, { ...fields, requestId }); } catch (err) { fail(err); }
      });
    }

    async function job(type: string, fields: Record<string, unknown>): Promise<PluginPageJob> {
      const reply = await request(type, fields);
      if (reply.status === "error") throw hostError(reply);
      if (reply.status !== "jobState" || !isJob(reply.job)) throw invalidReply();
      return reply.job;
    }

    async function resource(fields:Record<string,unknown>):Promise<PluginResourceResult>{
      if(closed)throw disconnected();
      if(!canResources)return {kind:"unavailable"};
      const r=await request("guiResource",fields);
      if(r.kind==="reference"&&typeof r.resourceRef==="string")return {kind:r.kind,resourceRef:r.resourceRef};
      if(r.kind==="located"||r.kind==="stale"||r.kind==="denied"||r.kind==="unavailable")return {kind:r.kind};
      if(r.kind==="receipt"&&isRecord(r.receipt)){
        const {status,runRef,expiresAt}=r.receipt;
        if(status==="accepted"&&typeof runRef==="string"&&typeof expiresAt==="number")return {kind:"receipt",receipt:{status,runRef,expiresAt}};
        if(status==="unavailable"||status==="conflict"||status==="pending_verification")return {kind:"receipt",receipt:{status}};
      }
      throw invalidReply();
    }
    async function interaction(action:import("./protocol.js").InteractionPageAction):Promise<import("./protocol.js").InteractionPageResponse>{
      if(closed)throw disconnected();
      if(!canInteract)return {kind:"unavailable",code:"unsupported_route"};
      const r=await request("guiInteraction",{action});
      if(r.kind==="ok")return {kind:"ok"};
      if(r.kind==="unavailable"&&typeof r.code==="string")return {kind:"unavailable",code:r.code};
      if(r.kind==="draft"&&Array.isArray(r.fields)&&isRevision(r.revision)&&isToolInteractionRequest(r.request))return {kind:"draft",fields:r.fields,revision:r.revision,request:r.request};
      throw invalidReply();
    }
    const client: PluginPageConnection = {
      interaction:{read:()=>interaction({op:"read"}),setField:f=>interaction({...f,op:"draft"}),focusImage:fieldId=>interaction({op:"focusImage",fieldId}),review:()=>interaction({op:"review"})},
      issueResource:selection=>resource({op:"issue",selection}),
      openResource:use=>resource({op:"open",use}),
      lookupAutomation:use=>resource({op:"lookup",use}),
      get state() { return state!; },
      get appearance() { return appearance; },
      get supportsJobs() { return jobs; },
      async queryApi(query) {
        if (closed) throw disconnected();
        if (!validApiQuery(query)) throw new PluginPageError("invalid_query", "Expected only a declared ID, kind and versions");
        if (!canQuery) return { status: "unsupported_host" };
        const versions = [...query.versions];
        const reply = await request("guiQueryApi", { query: { kind: query.kind, id: query.id, versions } });
        const answer = readApiAvailability(reply, versions);
        if (!answer) throw invalidReply();
        return answer;
      },
      async call(method, params) {
        const reply = await request("guiCall", { method, ...(params !== undefined ? { params } : {}) });
        if (reply.status === "error" || reply.outcome === "error" || reply.outcome === "rejected") throw hostError(reply);
        if (reply.status !== "called" || reply.outcome !== "ok") throw invalidReply();
        return reply.data;
      },
      startJob: (method, params) => job("guiStartJob", { method, ...(params !== undefined ? { params } : {}) }),
      getJob: jobId => job("guiGetJob", { jobId }),
      cancelJob: jobId => job("guiCancelJob", { jobId }),
      dispose,
    };

    port.onmessage = ({ data: frame }: MessageEvent<unknown>) => {
      if (closed || !isRecord(frame) || frame.protocol !== envelope.protocol || frame.version !== envelope.version ||
          frame.channel !== envelope.channel || frame.instanceId !== envelope.instanceId) return;
      if (frame.type === "guiCallResult" || frame.type === "guiJobResult" || frame.type === "guiQueryApiResult" || frame.type==="guiResourceResult" || frame.type==="guiInteractionResult") {
        if (typeof frame.requestId !== "string") return;
        const entry = pending.get(frame.requestId);
        if (!entry || entry.resultType !== frame.type) return;
        if (!isRecord(frame.result)) { entry.fail(invalidReply()); return; }
        if (frame.result.status === "called" && frame.result.commandId !== frame.requestId) return;
        entry.settle(frame.result);
      } else if (frame.type === "guiState") {
        if (typeof frame.surfaceId !== "string" || !isRevision(frame.stateRevision) || !("state" in frame)) return;
        if (state && state.surfaceId !== frame.surfaceId) return;
        const snapshot = Array.isArray(frame.streams);
        const updated = !state || frame.stateRevision > state.revision;
        if (updated) state = { surfaceId: frame.surfaceId, revision: frame.stateRevision, value: frame.state };
        if (!connected && snapshot) {
          jobs = isRecord(frame.pageFeatures) && frame.pageFeatures.jobs === true;
          canInteract=isRecord(frame.pageFeatures)&&frame.pageFeatures.interaction===true;
          canResources=isRecord(frame.pageFeatures)&&frame.pageFeatures.resources===true;
          canQuery = isRecord(frame.pageFeatures) && frame.pageFeatures.apiQuery === true;
          connected = true;
          clearTimeout(timer);
          resolve(client);
        }
        if (updated && state) onEvent?.({ type: "state", ...state });
        // Do not retain a second, unbounded log on the page. Preserve the Host's reset/cursor semantics.
        if (Array.isArray(frame.streams)) for (const item of frame.streams) {
          const event = streamEvent(item, "text");
          if (event && !closed) onEvent?.(event);
        }
      } else if (frame.type === "guiStream") {
        const event = streamEvent(frame, "chunk");
        if (event) onEvent?.(event);
      } else if (frame.type === "hostAppearance" && (frame.theme === "light" || frame.theme === "dark") && typeof frame.locale === "string") {
        appearance = { theme: frame.theme, locale: frame.locale };
        onEvent?.({ type: "appearance", ...appearance });
      } else if (frame.type === "guiJobUpdated" && isJob(frame.job)) {
        onEvent?.({ type: "job", job: frame.job });
      } else if (frame.type === "guiWorkspaceInvalidated" && isRevision(frame.revision)) {
        onEvent?.({ type: "workspaceInvalidated", revision: frame.revision });
      }
    };
    doc.addEventListener("pagehide", dispose);
    signal?.addEventListener("abort", dispose);
    port.onmessageerror = dispose;
    port.addEventListener("close", dispose);
    try {
      doc.parent.postMessage({ ...envelope, type: "ready", guiBridge: true }, "*", [peer]);
      send("guiSubscribe", { includePageFeatures: true, ...(sinceStreamWatermark ? { sinceStreamWatermark } : {}) });
    } catch {
      peer.close();
      close(new PluginPageError("connection_failed", "Could not establish the plugin page channel"));
    }
  });
}
