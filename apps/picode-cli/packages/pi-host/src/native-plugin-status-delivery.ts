import { randomUUID } from "node:crypto";
import { PLUGIN_UI_SESSION_STATUS_READ as STATUS_READ, PLUGIN_UI_RUNNER_PROTOCOL_VERSION as version, type PluginUiRunnerHostFrame, type PluginUiRunnerHostReadFrame } from "@picode/contracts";
import { createNativePluginUiRunnerWorkspaceChangesDelivery } from "./native-plugin-ui-runner-workspace-changes.js";
import type { NativePluginUiRunnerHostRead } from "./native-plugin-ui-runner-types.js";

export { PLUGIN_UI_SESSION_STATUS_READ as STATUS_READ, PLUGIN_UI_SESSION_STATUS_CHANGED as STATUS_EVENT } from "@picode/contracts";

/** One bounded invalidation stream; neither its ACK nor its revision describes an execution. */
export function createStatusDelivery(input: {
  current(): boolean;
  post(frame: PluginUiRunnerHostFrame): boolean;
  read: NativePluginUiRunnerHostRead;
  onClose(): void;
}) {
  const id = `status:${randomUUID()}`, abort = new AbortController();
  let revision = 0, lastRead = 0, acknowledged = 0, permittedRead = 0;
  let reading = false;
  const queue = createNativePluginUiRunnerWorkspaceChangesDelivery({
    canDeliver: input.current,
    send: (sequence, payload) => input.post({type:"hostSessionStatusEvent",version,id,sequence,payload}),
  });
  function release() {
    if (abort.signal.aborted) return;
    abort.abort(); queue.close(); input.onClose();
  }
  const live = () => {
    if (abort.signal.aborted || queue.closed || !input.current()) { release(); return false; }
    return true;
  };
  return {
    get closed() { return abort.signal.aborted; },
    offer() { if (live() && !queue.offer({revision:++revision})) release(); },
    ack(frameId:string, seq:number) {
      if (id !== frameId || !live() || !queue.ack(seq)) return false;
      acknowledged = seq; return true;
    },
    async read(frame:PluginUiRunnerHostReadFrame) {
      if (frame.id !== id || frame.statusLeaseId !== id || frame.sequence <= lastRead || !live()) return;
      lastRead = frame.sequence;
      const reply = (status:"ok"|"unavailable"|"denied", output?:unknown) => {
        if (live() && !input.post({ type:"hostReadResult",version,id,sequence:frame.sequence,status,...(status==="ok"?{output}:{}) })) release();
      };
      if (!acknowledged || frame.capability !== STATUS_READ || frame.input !== undefined &&
          (typeof frame.input !== "object" || frame.input === null || Array.isArray(frame.input) || Object.keys(frame.input).length > 0)) return reply("denied");
      if (reading || permittedRead === acknowledged) return reply("unavailable");
      reading = true; permittedRead = acknowledged;
      try { reply("ok",await input.read(STATUS_READ,{},abort.signal)); }
      catch { reply("unavailable"); } finally { reading=false; }
    },
    release,
  };
}
