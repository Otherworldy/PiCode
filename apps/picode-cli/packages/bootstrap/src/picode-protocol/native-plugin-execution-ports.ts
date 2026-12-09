import type { PluginReceiptRecord, SessionId } from "@picode/contracts";
import { PiToV4Projector, readPiJsonl } from "@picode/pi-host";
import { isRemoteWorkspaceIdentity,uuidv7,type ZCodeWorkspaceRef } from "@picode/shared";
import { authoritativeSessionWorkspaceKey } from "../picode-protocol-v4/native-plugin-history-dispatch.js";
import { createPiSessionRecord } from "./pi-session-record.js";
import type { ZCodeProtocolAgentServerContext } from "./server-types.js";
import { executionTurnEvidence } from "./native-plugin-execution-evidence.js";
import { commandClient,executionInputDigest,type ExecutionOwnerPorts,type SessionExecutionOrigin } from "./native-plugin-session-executions.js";

export function sessionExecutionPorts(ctx:ZCodeProtocolAgentServerContext):ExecutionOwnerPorts{
 const live=(key:string,id:string)=>{
  const r=ctx.sessions.get(id);return r?.workspace.workspaceKey===key&&r.hosted?.identity===key?r.hosted:undefined;
 };
 const transcript=async(key:string,id:string)=>{
  if(!ctx.piHost||isRemoteWorkspaceIdentity(key))return;
  const meta=await ctx.deps.sessionStore?.getSession(id as SessionId);if(!meta||meta.id!==id||authoritativeSessionWorkspaceKey(meta)!==key)return;
  const read=await ctx.piHost.readScopedSessionHistory({sessionId:id,identity:key,verifiedWorkspacePath:meta.path?.trim()||meta.directory});
  if(read.status==="found"&&read.identity===key&&read.sessionId===id)return read;
 };
 const gateway=()=>{if(!ctx.v4Gateway||!ctx.piHost)throw Error("Execution owner unavailable");return ctx.v4Gateway;};
 const keyOf=(r:PluginReceiptRecord)=>({commandId:r.commandId,sessionId:r.op==="create"?null:r.sessionId});
 const query=async(r:PluginReceiptRecord)=>(await gateway().queryCommands({commands:[keyOf(r)]})).results[0]?.result;
 const exactQueue=(o:SessionExecutionOrigin,r:PluginReceiptRecord)=>live(o.workspaceKey,r.sessionId!)?.queue.snapshot().items.find(item=>item.sourceCommandId===r.commandId&&item.clientId===commandClient(r)&&item.delivery.admitted==="queue"&&r.target&&executionInputDigest(r.target,item.text)===r.digest);
 const matchingCreate=(ack:Awaited<ReturnType<typeof query>>)=>ack&&ack!=="unknown"&&(ack.status==="accepted"||ack.status==="duplicate")&&ack.result?.type==="createSession"?ack.result.sessionId:undefined;
 return {
  owns:async(key,id)=>!isRemoteWorkspaceIdentity(key)&&(Boolean(live(key,id))||Boolean(!ctx.sessions.has(id)&&await transcript(key,id))),
  async create(o,r){
   o.verify();
   return matchingCreate(await gateway().handleCommand({...keyOf(r),clientId:commandClient(r),type:"createSession",issuedAt:Date.now(),payload:{workspaceId:o.workspaceKey}},o.verify,{workspaceKey:o.workspaceKey,workspacePath:o.workspacePath,...(o.workspaceKey!==o.workspacePath?{workspaceIdentity:o.workspaceKey}:{})}));
  },
  findCreated:async(r)=>matchingCreate(await query(r)),
  async submit(o,r,text){
   if(!r.sessionId||!r.target)return "failed";
   const id=r.sessionId, key=o.workspaceKey;
   let target=live(key,id);
   if(!target){
    const scoped=await transcript(key,id);if(!scoped)return "failed";
    const workspace:ZCodeWorkspaceRef={workspacePath:scoped.workspacePath,workspaceKey:key,...(scoped.workspacePath!==key?{workspaceIdentity:key}:{})};
    await gateway().prepareOwnedInput(id,workspace,async()=>{
     o.verify();if(ctx.sessions.has(id))return;
     await createPiSessionRecord(ctx,{workspace,sessionId:id,storedSession:scoped});
    });
    target=live(key,id);
   }
   if(!target)return "failed";
   const verify=()=>{o.verify();if(live(key,id)!==target)throw Error("Execution target changed");};
   verify();
   const ack=await gateway().handleCommand({type:"sendText",...keyOf(r),clientId:commandClient(r),issuedAt:Date.now(),payload:{text,requestedDelivery:"queue",source:{kind:"pluginPanel",contributionId:o.contributionId,pluginId:o.pluginId}}},verify);
   if(ack.status==="rejected"||ack.status==="stale"||ack.status==="noop")return "failed";
   if((ack.status==="accepted"||ack.status==="duplicate")&&ack.result?.type==="inputAccepted")return ack.result.delivery==="queue"?"queued":ack.result.delivery==="startNow"?"running":"pending_verification";
   return "pending_verification";
  },
  async evidence(o,r){
   if(!r.sessionId)return null;
   if(exactQueue(o,r))return {phase:"queued",turnId:null};
   const terminal=r.phase==="succeeded"||r.phase==="cancelled"||r.phase==="failed";
   const rows=live(o.workspaceKey,r.sessionId)?.projector.getSnapshot().rows.window;
   const active=rows?executionTurnEvidence(r,rows,terminal):null;if(active)return active;
   // 不用回放器的 EOF 代替真实完成；只用限定转录定位此前已结算的输出。
   if(terminal&&r.turnId){
    const saved=await transcript(o.workspaceKey,r.sessionId);if(!saved)return null;
    const projector=new PiToV4Projector(r.sessionId,"plugin-execution-proof");
    for(const e of readPiJsonl(saved.content).events)projector.apply(e);
    return executionTurnEvidence(r,projector.getSnapshot().rows.window,true);
   }
   return null;
  },
  async cancelQueued(o,r){
   if(!r.sessionId)return false;
   const id=r.sessionId,item=exactQueue(o,r);if(!item||item.dispatch.state==="reserved")return false;
   const target=live(o.workspaceKey,id);
   const verify=()=>{o.verify();if(live(o.workspaceKey,id)!==target||exactQueue(o,r)?.queueItemId!==item.queueItemId)throw Error("Execution no longer queued");};
   verify();const ack=await gateway().handleCommand({type:"deleteQueueItem",commandId:uuidv7(),clientId:commandClient(r),issuedAt:Date.now(),sessionId:id,baseRevision:gateway().ownerRevision(id),payload:{queueItemId:item.queueItemId}},verify);
   return ack.status==="accepted";
  },
  watch(o,r,wake){return live(o.workspaceKey,r.sessionId!)?.onDeltas(wake)??(()=>{});}
 };
}
