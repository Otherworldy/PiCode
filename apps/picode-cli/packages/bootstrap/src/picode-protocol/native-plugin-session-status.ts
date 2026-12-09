import { deriveSessionRunPhase } from "@picode/shared/picode-protocol-v4";
import type { NativePluginBinding, NativePluginUiRunner } from "@picode/pi-host";
import type { ZCodeProtocolAgentServerContext } from "./server-types.js";

export { PLUGIN_UI_SESSION_STATUS_READ as STATUS_READ, PLUGIN_UI_SESSION_STATUS_CHANGED as STATUS_EVENT } from "@picode/contracts";
type Status = {state:"busy"|"idle"};
interface Source {
  read(): Status;
  onChange?(signal: () => void): () => void;
}
export type SessionStatusPort = (workspaceKey:string, sessionId:string) => Source | undefined;

export function sessionStatusSource(sessions: ZCodeProtocolAgentServerContext["sessions"], key:string, id:string): Source | undefined {
  const record = sessions.get(id), hosted = record?.hosted;
  if (!hosted || !record || record.workspace.workspaceKey !== key) return;
  const read = ():Status => {
    if (sessions.get(id) !== record) throw new Error("Session status target changed");
    const phase = deriveSessionRunPhase(hosted.projector.getSnapshot());
    return {state: phase === "running" || phase === "prewarming" ? "busy" : "idle"};
  };
  return { read, onChange(notify) {
    let previous = read().state;
    return hosted.onDeltas(() => {
      if (sessions.get(id) !== record) return;
      const current = read().state;
      if (current !== previous) { previous = current; notify(); }
    });
  }};
}

export function boundStatusAccess(port:SessionStatusPort|undefined,b:NativePluginBinding|undefined,verify:()=>void) {
  if (!port || !b || b.scope.kind !== "session" || !b.scope.workspaceKey || !b.scope.sessionId) return;
  const {workspaceKey,sessionId}=b.scope;
  const target = () => port(workspaceKey,sessionId);
  if (!target()) return;
  return {
    read(raw:unknown,signal:AbortSignal) {
      verify(); signal.throwIfAborted();
      if (raw !== undefined && (!raw || typeof raw !== "object" || Array.isArray(raw) || Object.keys(raw).length)) throw new Error("Expected empty status query");
      const state=target()?.read(); if (!state) throw new Error("Session status unavailable");
      verify(); return state;
    },
    async observe(runner:NativePluginUiRunner,current:()=>boolean) {
      const source=target(); if (!source?.onChange || !current()) return;
      let detach:(()=>void)|undefined;
      const lease=await runner.watchHostSessionStatus(current,()=>detach?.());
      if (!lease) return;
      try {
        if (!current()) {lease.release();return;}
        verify();
        detach=source.onChange(()=>lease.offer());
        if (lease.closed) {detach();return;}
        return lease;
      } catch {lease.release(); return;}
    },
  };
}
