import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqliteSessionStore } from "@picode/adapters/storage";
import { uuidv7, type PluginExecutionReply } from "@picode/shared";
import { PluginSessionExecutions, type SessionExecutionOrigin, type ExecutionOwnerPorts } from "./native-plugin-session-executions.js";
const testSignal=new AbortController().signal;
async function fixture(t:import("node:test").TestContext){
 const root=await mkdtemp(join(tmpdir(),"picode-execution-")); const file=join(root,"s.sqlite");
 let db=new SqliteSessionStore({dbPath:file});t.after(async()=>{db.close();await rm(root,{recursive:true,force:true});});
 const sessions=new Set(["existing"]);let created=0,submitted=0,current=true,failDispatch=false;
 const origin:SessionExecutionOrigin={workspacePath:"/repo",workspaceKey:"A",installIdentity:"one",installDigest:"digest",pluginId:"p",contributionId:"panel",verify:()=>{if(!current)throw Error("revoked");}};
 let evidence:Awaited<ReturnType<ExecutionOwnerPorts["evidence"]>>=null;
 const ports:ExecutionOwnerPorts={owns:async(k,s)=>k==="A"&&sessions.has(s),
 create:async()=>{const id="new-"+(++created);sessions.add(id);return id;}, findCreated:async()=>undefined,
 submit:async()=>{submitted++; if(failDispatch)throw Error("receipt lost");return "queued";},
 evidence:async()=>evidence, cancelQueued:async()=>false, watch:()=>()=>{}};
 let clock=Date.now();const now=()=>clock;let owner=new PluginSessionExecutions(db.pluginReceipts,ports,now);
 const invoke=(body:Record<string,unknown>,ctx=origin,cap="session.execution."+({get:"read",changes:"read",wait:"read",result:"read",lookup:"read"}[String(body.op) as "get"|"changes"|"wait"|"result"|"lookup"]??String(body.op)))=>owner.request(cap,{version:1,...body},ctx,testSignal);
 return {invoke,origin,ports,store:()=>db.pluginReceipts,advance:(ms:number)=>{clock+=ms;},calls:()=>[created,submitted],setCurrent:(v:boolean)=>{current=v},fail:()=>{failDispatch=true},setEvidence:(v:typeof evidence)=>{evidence=v},restart:()=>{db.close();db=new SqliteSessionStore({dbPath:file});owner=new PluginSessionExecutions(db.pluginReceipts,ports,now);}};
}
function session(r:PluginExecutionReply){assert.equal(r.kind,"session");return r.sessionRef;}
function snap(r:PluginExecutionReply){assert.equal(r.kind,"snapshot");return r.snapshot;}
test("a trusted choice is call-local; neither metadata nor a plugin-supplied bare id can bind",async t=>{
 const h=await fixture(t),key=uuidv7();
 assert.deepEqual(await h.invoke({op:"bind",key}),{kind:"error",code:"gesture_required"});
 assert.deepEqual(await h.invoke({op:"bind",key,sessionId:"existing"}),{kind:"error",code:"invalid_request"});
 assert.deepEqual(await h.invoke({op:"bind",key},{...h.origin,selection:()=>"metadata"}),{kind:"error",code:"unavailable"});
 const r=session(await h.invoke({op:"bind",key},{...h.origin,selection:()=>"existing"}));
 assert.deepEqual(await h.invoke({op:"submit",key:uuidv7(),sessionRef:r,text:"review"},{...h.origin,workspaceKey:"B"}),{kind:"error",code:"unavailable"});
 assert.deepEqual(await h.invoke({op:"create",key:uuidv7()},h.origin,"session.create"),{kind:"error",code:"not_granted"});
});
test("duplicate create, two clients, restart and lost admission ACK never dispatch another command",async t=>{
 const h=await fixture(t), key=uuidv7(); const first=await h.invoke({op:"create",key});const ref=session(first);
 assert.deepEqual(await h.invoke({op:"create",key}),first);h.fail();
 const submit={op:"submit",key:uuidv7(),sessionRef:ref,text:"review"};
 const [a,b]=await Promise.all([h.invoke(submit),h.invoke(submit)]);const x=snap(a);assert.equal(snap(b).executionRef,x.executionRef);
 assert.equal(x.phase,"pending_verification"); h.restart();
 assert.equal(snap(await h.invoke(submit)).executionRef,x.executionRef);assert.deepEqual(h.calls(),[1,1]);
 assert.deepEqual(await h.invoke({...submit,text:"changed"}),{kind:"error",code:"conflict"});
 h.setEvidence({phase:"succeeded",turnId:"exact",output:{text:"only this turn",truncated:false}});
 const settled=snap(await h.invoke({op:"lookup",key:submit.key,sessionRef:ref}));assert.equal(settled.phase,"succeeded");assert.ok(settled.resultRef);
 assert.deepEqual(await h.invoke({op:"result",resultRef:settled.resultRef}),{kind:"output",text:"only this turn",truncated:false});
 h.setCurrent(false);assert.deepEqual(await h.invoke({op:"get",executionRef:x.executionRef}),{kind:"error",code:"stale_binding"});
 assert.deepEqual(h.calls(),[1,1]);
});

for(const boundary of ["reserved","dispatching","admitted","settled"] as const){
 test("cold reconciliation never resends after interruption at "+boundary,async t=>{
  const h=await fixture(t);
  const ref=session(await h.invoke({op:"create",key:uuidv7()}));
  const submit={op:"submit",sessionRef:ref,key:uuidv7(),text:"only once"};
  const store=h.store();
  if(boundary==="reserved"){
   const reserve=store.reserve.bind(store);store.reserve=async(input)=>{await reserve(input);throw Error("lost after insert");};
  }else if(boundary==="dispatching"){
   const change=store.change.bind(store);store.change=async(old,next)=>{const row=await change(old,next);if(next.phase==="dispatching")throw Error("lost after claim");return row;};
  }else if(boundary==="admitted"){h.fail();}
  await h.invoke(submit);
  if(boundary==="settled"){
   h.setEvidence({phase:"succeeded",turnId:"exact",output:{text:"exact",truncated:false}});
   const lost=snap(await h.invoke({op:"lookup",sessionRef:ref,key:submit.key}));assert.equal(lost.phase,"succeeded");h.setEvidence(null);
  }
  h.restart();
  const retry=snap(await h.invoke(submit));
  assert.equal(retry.phase,boundary==="settled"?"succeeded":"pending_verification");
  assert.equal(h.calls()[1],boundary==="reserved"||boundary==="dispatching"?0:1);
 });
}
test("cursor reset, cross-reference, unchanged version, expiry and old installation cannot reveal another execution",async t=>{
 const h=await fixture(t),ref=session(await h.invoke({op:"create",key:uuidv7()}));
 const q={op:"submit",sessionRef:ref,key:uuidv7(),text:"input"};
 const r=snap(await h.invoke(q));h.setEvidence({phase:"queued",turnId:null});
 const read=(extra:Record<string,unknown>)=>h.invoke({op:"changes",executionRef:r.executionRef,cursor:extra});
 assert.deepEqual(await read({executionRef:r.executionRef,sequence:r.sequence}),{kind:"changes",reset:false,cursor:{executionRef:r.executionRef,sequence:r.sequence},items:[]});
 for(const sequence of [0,r.sequence+2]){const c=await read({executionRef:r.executionRef,sequence});assert.equal(c.kind,"changes");assert.equal(c.reset,true);assert.deepEqual(c.items,[]);}
 const other=snap(await h.invoke({...q,key:uuidv7(),text:"two"}));assert.deepEqual(await read({executionRef:other.executionRef,sequence:0}),{kind:"error",code:"unavailable"});
 assert.deepEqual(await h.invoke({op:"get",executionRef:r.executionRef},{...h.origin,installIdentity:"reinstalled"}),{kind:"error",code:"unavailable"});
 h.advance(86_500_000);assert.deepEqual(await h.invoke(q),{kind:"error",code:"expired"});assert.deepEqual(await h.invoke({op:"get",executionRef:r.executionRef}),{kind:"error",code:"expired"});assert.deepEqual(h.calls(),[1,2]);
});
