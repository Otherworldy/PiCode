import {installedOwnerKey} from "./native-plugin-installed-owner.js";
import { createHash, randomUUID } from "node:crypto";
import type { PluginReceiptRecord, PluginReceiptStorePort, PluginReceiptState } from "@picode/contracts";
import { parsePluginExecutionRequest, pluginExecutionKeyWindow, uuidv7, type PluginExecutionRequest, type PluginExecutionReply, type PluginExecutionSnapshot } from "@picode/shared";

/** Captured by the Host. Neither runner input nor iframe frozenContext is an authority. */
export interface SessionExecutionOrigin {
 workspaceKey:string; workspacePath:string; pluginId:string; installIdentity:string; installDigest:string; contributionId:string;
 verify():void;
 selection?():string|undefined;
}
export type ExecutionEvidence={phase:PluginExecutionSnapshot["phase"];turnId:string|null;output?:{text:string;truncated:boolean}};
export interface ExecutionOwnerPorts {
 owns(workspace:string,sessionId:string):Promise<boolean>;
 create(origin:SessionExecutionOrigin,record:PluginReceiptRecord):Promise<string|undefined>;
 findCreated(record:PluginReceiptRecord):Promise<string|undefined>;
 submit(origin:SessionExecutionOrigin,record:PluginReceiptRecord,text:string):Promise<"queued"|"running"|"failed"|"pending_verification">;
 evidence(origin:SessionExecutionOrigin,record:PluginReceiptRecord):Promise<ExecutionEvidence|null>;
 cancelQueued(origin:SessionExecutionOrigin,record:PluginReceiptRecord):Promise<boolean>;
 watch(origin:SessionExecutionOrigin,record:PluginReceiptRecord,wake:()=>void):()=>void;
}
type ErrorCode=Extract<PluginExecutionReply,{kind:"error"}>["code"];
const error=(code:ErrorCode):PluginExecutionReply=>({kind:"error",code});
const terminal=(p:PluginReceiptState["phase"])=>p==="succeeded"||p==="failed"||p==="cancelled";
const hash=(value:unknown)=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const executionInputDigest=(ref:string,text:string)=>hash(["submit",ref,text]);
export const commandClient=(record:Pick<PluginReceiptRecord,"commandId">)=>"native-execution:"+record.commandId;

const MAX_WAITERS=64;
export class PluginSessionExecutions{
 private waiters=0;
 constructor(private readonly store:PluginReceiptStorePort,private readonly ports:ExecutionOwnerPorts,private readonly now=Date.now){}
 async request(cap:string,raw:unknown,origin:SessionExecutionOrigin,signal:AbortSignal):Promise<PluginExecutionReply>{
  const parsed=parsePluginExecutionRequest(raw,id=>id===cap);if(!parsed.request)return error(parsed.error);
  const check=()=>{signal.throwIfAborted();origin.verify();};
  try{
   check();
   const reply=await this.handle(parsed.request,origin,check,signal);
   check();return reply;
  }catch{try{check();}catch{return error("stale_binding");}return error("unavailable");}
 }
 private async change(r:PluginReceiptRecord,state:Partial<PluginReceiptState>){
  const saved=await this.store.change(r,{phase:r.phase,sessionId:r.sessionId,turnId:r.turnId,cancelRequested:r.cancelRequested,...state});
  const current=saved??await this.store.byRef(r.owner,r.ref);if(!current)throw Error("Missing receipt");return current;
 }
 private async handle(q:PluginExecutionRequest,o:SessionExecutionOrigin,check:()=>void,signal:AbortSignal):Promise<PluginExecutionReply>{
  const owner=installedOwnerKey(o);
  if("key" in q){
   const window=pluginExecutionKeyWindow(q.key,this.now());if(window.error)return error(window.error);
   if(q.op==="create"||q.op==="bind"){
    const selected=q.op==="bind"?o.selection?.():undefined;
    if(q.op==="bind"&&!selected)return error("gesture_required");
    if(selected&&!await this.ports.owns(o.workspaceKey,selected))return error("unavailable");
    const digest=hash([q.op,selected??null]);check();
    const {record,inserted}=await this.store.reserve({owner,key:q.key,digest,op:q.op,target:null,sessionId:selected??null,ref:"ps_"+randomUUID(),commandId:uuidv7(),expiresAt:window.expiresAt});
    if(record.digest!==digest||record.op!==q.op)return error("conflict");
    let r=record;
    if(inserted){
     check();if(selected&&o.selection?.()!==selected)return error("stale_binding");
     const claimed=await this.store.change(r,{...r,phase:"dispatching"});if(!claimed)return error("pending_verification");
     r=claimed;check();
     const id=selected??await this.ports.create(o,r).catch(()=>undefined);
     if(id&&await this.ports.owns(o.workspaceKey,id)){
      if(selected&&o.selection?.()!==selected)return error("stale_binding");
      r=await this.change(r,{sessionId:id,phase:"bound"});
     }
    }else if(r.phase!=="bound"&&q.op==="create"){
     const id=await this.ports.findCreated(r);if(id&&await this.ports.owns(o.workspaceKey,id))r=await this.change(r,{sessionId:id,phase:"bound"});
    }
    if(r.phase!=="bound"||!r.sessionId)return error("pending_verification");
    return await this.ports.owns(o.workspaceKey,r.sessionId)?{kind:"session",sessionRef:r.ref}:error("unavailable");
   }
   const target=await this.store.byRef(owner,q.sessionRef);
   if(!target||target.phase!=="bound"||!target.sessionId||!await this.ports.owns(o.workspaceKey,target.sessionId))return error("unavailable");
   check();
   if(q.op==="lookup"){
    const r=await this.store.byKey(owner,q.key);
    return r?.op==="submit"&&r.target===target.ref?this.readSnapshot(o,r):error("unavailable");
   }
   const digest=executionInputDigest(target.ref,q.text);
   const {record,inserted}=await this.store.reserve({owner,key:q.key,digest,op:q.op,target:target.ref,sessionId:target.sessionId,ref:"px_"+randomUUID(),commandId:uuidv7(),expiresAt:window.expiresAt});
   if(record.digest!==digest||record.target!==target.ref||record.op!=="submit")return error("conflict");
   if(!inserted)return this.readSnapshot(o,record);
   check();
   const r=await this.store.change(record,{...record,phase:"dispatching"});if(!r)return this.readSnapshot(o,record);
   check();
   const phase=await this.ports.submit(o,r,q.text).catch(()=>"pending_verification" as const);
   const saved=await this.change(r,{phase});return {kind:"snapshot",snapshot:this.snapshot(saved)};
  }
  const ref=q.op==="result"?"px_"+q.resultRef.slice(3):q.executionRef;
  let r=await this.store.byRef(owner,ref);
  if(!r||r.op!=="submit"||!r.sessionId)return error("unavailable");
  if(this.now()>=r.expiresAt)return error("expired");
  if(!await this.ports.owns(o.workspaceKey,r.sessionId))return error("unavailable");
  check();
  if(q.op==="changes"&&q.cursor.executionRef!==ref)return error("unavailable");
  const fact=await this.refresh(o,r);r=fact.record;check();
  if(q.op==="result")return r.phase==="succeeded"&&fact.output?{kind:"output",...fact.output}:error("unavailable");
  if(q.op==="wait"&&r.sequence<=q.after&&!terminal(r.phase))return this.wait(o,r,q.after,q.timeoutMs,signal,check);
  if(q.op==="cancel"&&!terminal(r.phase)){
   if(r.phase!=="queued")return error("cannot_cancel");
   check();if(!await this.ports.cancelQueued(o,r))return error("cannot_cancel");
   r=await this.change(r,{phase:"cancelled",cancelRequested:true});
  }
  const snapshot=this.snapshot(r,Boolean(fact.output));
  if(q.op==="changes"){
   const diff=r.sequence-q.cursor.sequence,reset=diff<0||diff>1;
   return {kind:"changes",reset,cursor:{executionRef:ref,sequence:r.sequence},items:diff===1?[snapshot]:[]};
  }
  return {kind:"snapshot",snapshot};
 }
 private snapshot(r:PluginReceiptRecord,output=false):PluginExecutionSnapshot{
  const phase=r.phase==="reserved"||r.phase==="dispatching"||r.phase==="bound"?"pending_verification":r.phase;
  return {executionRef:r.ref,phase,sequence:r.sequence,cancelRequested:r.cancelRequested,expiresAt:r.expiresAt,...(phase==="succeeded"&&output?{resultRef:"pr_"+r.ref.slice(3)}:{})};
 }
 private async refresh(o:SessionExecutionOrigin,r:PluginReceiptRecord){
  const fact=await this.ports.evidence(o,r);
  const consistent=fact&&(!r.turnId||fact.turnId===r.turnId);
  const phase=consistent?fact.phase:"pending_verification";
  // CAS 不能让并行查询回退已结算的业务事实。无证据只报告待核实，不消费派发权。
  if(!terminal(r.phase)&&r.phase!=="reserved"&&r.phase!=="dispatching"&&(r.phase!==phase||(!r.turnId&&consistent&&fact.turnId)))
   r=await this.change(r,{phase,turnId:consistent?fact.turnId??r.turnId:r.turnId});
  else if(consistent&&!terminal(r.phase)&&phase!=="pending_verification"&&(r.phase==="reserved"||r.phase==="dispatching"))
   r=await this.change(r,{phase,turnId:fact.turnId});
  // CAS 败给了所有者的终态提交时，旧读没有输出，必须以已提交的证据再核对一次。
  const completed=r.phase==="succeeded"&&(!consistent||fact.phase!==r.phase)?await this.ports.evidence(o,r):fact;
  return {record:r,output:completed?.phase==="succeeded"&&r.phase===completed.phase&&completed.turnId===r.turnId?completed.output:undefined};
 }
 private async readSnapshot(o:SessionExecutionOrigin,r:PluginReceiptRecord):Promise<PluginExecutionReply>{
  if(this.now()>=r.expiresAt)return error("expired");
  const f=await this.refresh(o,r);return {kind:"snapshot",snapshot:this.snapshot(f.record,Boolean(f.output))};
 }
 private async wait(o:SessionExecutionOrigin,r:PluginReceiptRecord,after:number,timeout:number,signal:AbortSignal,check:()=>void):Promise<PluginExecutionReply>{
  if(this.waiters>=MAX_WAITERS)return error("limit");this.waiters++;
  const end=this.now()+timeout;
  let wake=()=>{},changed=false;
  const notify=()=>{changed=true;wake();};
  let release=()=>{};
  try{
   signal.addEventListener("abort",notify);release=this.ports.watch(o,r,notify);
   for(;;){
    changed=false;check();
    const saved=await this.store.byRef(r.owner,r.ref);if(!saved)return error("unavailable");
    const reply=await this.readSnapshot(o,saved);check();
    if(reply.kind!=="snapshot"||reply.snapshot.sequence>after||terminal(reply.snapshot.phase))return reply;
    const remaining=end-this.now();if(remaining<=0)return error("wait_timeout");
    if(!changed)await new Promise<void>(resolve=>{const timer=setTimeout(resolve,remaining);wake=()=>{clearTimeout(timer);resolve();};});
   }
  }finally{release();signal.removeEventListener("abort",notify);this.waiters--;}
 }
}
