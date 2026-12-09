import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SqliteSessionStore } from "@picode/adapters/storage";
import { InMemoryWorkspaceHookPolicyProvider } from "@picode/core";
import { createSdkSessionFactory, HostSessionRegistry } from "@picode/pi-host";
import { uuidv7,pluginExecutionCapabilities,type PluginExecutionRequest } from "@picode/shared";
import { V4InteractionRegistry } from "../picode-protocol-v4/interaction-registry.js";
import { sessionExecutionPorts } from "./native-plugin-execution-ports.js";
import { PluginSessionExecutions,type SessionExecutionOrigin } from "./native-plugin-session-executions.js";
import { createConversationV4Gateway } from "./v4-bridge.js";
import type {ZCodeProtocolAgentServerContext} from "./server-types.js";

test("a real Session admits queue inputs in order and never dispatches a retried plugin review after reopening", {timeout:30_000},async t=>{
 const root=await mkdtemp(join(tmpdir(),"picode-real-review-"));
 const dbPath=join(root,"session.sqlite");
 const started=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
 const requests:string[]=[];
 function open(){
  const store=new SqliteSessionStore({dbPath});
  const registry=new HostSessionRegistry({storageRoot:join(root,"meta"),nativeSessionsRoot:join(root,"sessions"),loadExtensions:false,readTitleSummarySettings:async()=>({enabled:false}),createSession:createSdkSessionFactory({agentDir:join(root,"agent"),stream:async function*(q){
   const current=JSON.stringify(q.messages.filter(m=>typeof m==="object"&&m!==null&&"role" in m&&m.role==="user").at(-1));
   requests.push(current);if(requests.length===1){started.resolve();await release.promise;}
   yield {type:"text",text:current.includes("review the diff")?"review answer":"user answer"};yield {type:"done"};
  }})});
  const ctx:ZCodeProtocolAgentServerContext={sessions:new Map(),piHost:registry,v4Interactions:new V4InteractionRegistry(),appRuntimePreferences:{modelIoFullRetentionEnabled:false,offPeakToolEnabled:false},deps:{sessionStore:store,createZCodeApp(){throw Error("No legacy runtime")},workspaceHookPolicyProvider:new InMemoryWorkspaceHookPolicyProvider()},notify(){},async requestClient(){throw Error("No client callback")}};
  const gateway=createConversationV4Gateway(ctx);ctx.v4Gateway=gateway;
  const owner=new PluginSessionExecutions(store.pluginReceipts,sessionExecutionPorts(ctx));
  return {ctx,gateway,request:(q:PluginExecutionRequest,o:SessionExecutionOrigin)=>owner.request(pluginExecutionCapabilities[q.op],q,o,new AbortController().signal),
   async close(){release.resolve();for(const r of ctx.sessions.values()){r.unsubscribe?.();await r.hosted?.dispose();}ctx.sessions.clear();gateway.dispose();store.close();}};
 }
 let app=open();
 t.after(async()=>{await app.close();await rm(root,{recursive:true,force:true,maxRetries:3});});
 const origin:SessionExecutionOrigin={pluginId:"review@fixture",contributionId:"review",workspaceKey:"local:review",workspacePath:root,installIdentity:"one",installDigest:"digest",verify(){}};
 const q=(op:PluginExecutionRequest)=>app.request(op,origin);
 const key=uuidv7(),made=await q({version:1,op:"create",key});
 assert.equal(made.kind,"session",JSON.stringify(made));assert.deepEqual(await q({version:1,op:"create",key}),made);
 assert.equal(app.ctx.sessions.size,1);assert.equal([...app.ctx.sessions.values()][0]?.hosted?.identity,"local:review");assert.equal([...app.ctx.sessions.values()][0]?.workspace.workspacePath,root);
 const [id]=app.ctx.sessions.keys(); const ended:string[]=[]; const hosted=app.ctx.sessions.get(id)?.hosted; assert.ok(hosted?.onLiveTurnEnd);hosted.onLiveTurnEnd(id=>ended.push(id));
 const user=await app.gateway.handleCommand({type:"sendText",sessionId:id,issuedAt:1,commandId:"human-message",clientId:"desktop",payload:{text:"user request",requestedDelivery:"queue"}});
 assert.equal(user.status,"accepted",JSON.stringify(user));await started.promise;
 const submit={version:1,op:"submit",sessionRef:made.sessionRef,key:uuidv7(),text:"review the diff"} as const;
 const accepted=await q(submit);assert.equal(accepted.kind,"snapshot",JSON.stringify(accepted));assert.equal(accepted.snapshot.phase,"queued");
 const executionRef=accepted.snapshot.executionRef;
 const again=await q(submit);assert.equal(again.kind,"snapshot");assert.equal(again.snapshot.executionRef,executionRef);assert.equal(requests.length,1);
 const cancelled=await q({...submit,key:uuidv7(),text:"do not deliver"});assert.equal(cancelled.kind,"snapshot");
 const ack=await q({version:1,op:"cancel",executionRef:cancelled.snapshot.executionRef});assert.equal(ack.kind,"snapshot",JSON.stringify(ack));assert.equal(ack.snapshot.phase,"cancelled");
 const timeout=await q({version:1,op:"wait",executionRef,after:again.snapshot.sequence,timeoutMs:10});assert.deepEqual(timeout,{kind:"error",code:"wait_timeout"});
 release.resolve();
 let settled=again;
 for(let i=0;i<8&&settled.snapshot.phase!=="succeeded";i++){const change=await q({version:1,op:"wait",executionRef,after:settled.snapshot.sequence,timeoutMs:1700});if(change.kind==="snapshot")settled=change;}
 assert.equal(settled.snapshot.phase,"succeeded",JSON.stringify({settled,ended,receipt:await app.ctx.deps.sessionStore?.pluginReceipts?.byCommand((app.ctx.sessions.get(id)?.hosted?.projector.getSnapshot().rows.window.find(r=>r.kind==="userInput"&&r.text==="review the diff") as {sourceCommandId:string}).sourceCommandId),requests:requests.length,rows:app.ctx.sessions.get(id)?.hosted?.projector.getSnapshot().rows.window.map(r=>({kind:r.kind,turn:r.turnId,entity:r.entityId,...(r.kind==="turnHeader"?{state:r.state,source:r.sourceCommandId}:{}),...(r.kind==="userInput"?{text:r.text,client:r.clientId,cmd:r.sourceCommandId,origin:r.origin}:{})}))}));assert.ok(settled.snapshot.resultRef);
 assert.deepEqual(await q({version:1,op:"result",resultRef:settled.snapshot.resultRef}),{kind:"output",text:"review answer",truncated:false});
 assert.equal(requests.length,2);assert.ok(requests[0]?.includes("user request"));assert.ok(requests[1]?.includes("review the diff"));
 await app.close();app=open();
 const restored=await q({version:1,op:"lookup",key:submit.key,sessionRef:made.sessionRef});
 assert.equal(restored.kind,"snapshot",JSON.stringify(restored));assert.equal(restored.snapshot.phase,"succeeded");assert.equal(restored.snapshot.executionRef,executionRef);
 assert.deepEqual(await q(submit),restored);assert.equal(requests.length,2);assert.equal(app.ctx.sessions.size,0);
 assert.ok(restored.snapshot.resultRef);assert.deepEqual(await q({version:1,op:"result",resultRef:restored.snapshot.resultRef}),{kind:"output",text:"review answer",truncated:false});
 const forged=await app.gateway.handleCommand({type:"createSession",sessionId:null,issuedAt:1,clientId:"native-execution:client",commandId:"external",payload:{workspaceId:root}});
 assert.equal(forged.status,"rejected");assert.equal(app.ctx.sessions.size,0);
});
