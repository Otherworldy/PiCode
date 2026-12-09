import assert from "node:assert/strict";
import test from "node:test";
import { ToolInteractionCalls, type ToolInteractionReceipt } from "./tool-interaction-calls.js";
import { persistentInteractionReceipt } from "./tool-interaction-history.js";
import { orderedInteractionRoute, runDedicatedInteraction } from "./tool-interaction-execute.js";

const scope = {workspaceKey:"isolated",sessionId:"s",pluginId:"demo",surfaceId:"reply",generation:"install-1"};
const declaration = {version:1 as const,title:"Evidence",fields:[{id:"body",label:"Body",required:true,accepts:["text","image"] as const}]};
const textAnswer = {status:"submitted" as const,answers:[{fieldId:"body",text:"explicit text"}]};
const png=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4AWP4DwQACfsD/c8LaHIAAAAASUVORK5CYII=","base64");
function setup(record:(r:ToolInteractionReceipt)=>Promise<void>=async()=>{}){
  const calls=new ToolInteractionCalls(scope);
  const flags={images:true,granted:true};
  const bound=calls.bind({...scope,toolName:"capture",toolCallId:"one",authorize:()=>flags.granted?"available":"not_granted",allowsImages:()=>flags.images,record},()=>{});
  const answer=bound.handle.request(declaration);
  const id=calls.pending()[0]!.interactionId;
  const mount={...scope,interactionId:id,instanceId:"desktop",attachmentId:"D",connectionGeneration:1,isCurrent:()=>true};
  return {calls,flags,bound,answer,id,mount};
}
test("same review key describes one frozen answer; failed persistence does not wake the tool",async()=>{
 let records=0;
 const {calls,bound,answer,id,mount}=setup(async()=>{if(++records===1)throw Error("store unavailable");});
 const p=calls.offer(id,mount,textAnswer,"retry");
 assert.deepEqual(calls.offer(id,mount,textAnswer,"retry"),p);
 assert.throws(()=>calls.offer(id,mount,{status:"cancelled"},"retry"),/submission_conflict/);
 assert.throws(()=>calls.offer(id,{...mount,instanceId:"phone"},textAnswer,"retry"),/submission_conflict/);
 await assert.rejects(calls.settle(id,p),/store unavailable/);
 assert.ok(calls.has(id));assert.equal(bound.answered,false);
 await Promise.all([calls.settle(id,p),calls.settle(id,p)]);assert.deepEqual(await answer,textAnswer);
 await calls.settle(id,p);assert.equal(records,2);bound.close();
});
test("stop before confirmation never restores a wait; stop at the persistence boundary restores only the receipt",async()=>{
 const first=setup();const original=first.calls.offer(first.id,first.mount,textAnswer,"early");
 const closed=assert.rejects(first.answer,/stale_binding/);first.calls.stop();await closed;
 assert.throws(()=>first.calls.settle(first.id,original),/stale_review/);
 const written=Promise.withResolvers<ToolInteractionReceipt>(),resume=Promise.withResolvers<void>();
 const f=setup(async r=>{written.resolve(r);await resume.promise;});
 const proof=f.calls.offer(f.id,f.mount,textAnswer,"confirmed");
 let delivered=0;const tool=f.answer.then(()=>{delivered++;});
 const settle=f.calls.settle(f.id,proof);const receipt=persistentInteractionReceipt(await written.promise);
 const rejected=assert.rejects(tool,/stale_binding/);f.calls.stop();resume.resolve();
 await Promise.all([rejected,assert.rejects(settle,/stale_binding/)]);
 assert.equal(receipt.summary.delivery,"unconfirmed");
 const cold=new ToolInteractionCalls(scope);cold.restoreReceipts([receipt]);
 await cold.settle(f.id,proof);assert.deepEqual(cold.pending(),[]);assert.equal(delivered,0);
 assert.throws(()=>cold.settle(f.id,{...proof,token:"not the confirmed token"}),/submission_conflict/);
});
test("stopping after acceptance invalidates even a still-running result converter",async()=>{
 const f=setup();const proof=f.calls.offer(f.id,f.mount,textAnswer,"done");
 await f.calls.settle(f.id,proof);await f.answer;f.calls.stop();
 await assert.rejects(f.bound.finish!({type:"result",text:"late"}),/stale_binding/);
});
test("image route loss keeps the draft; after acceptance read failure or revocation fails delivery",async()=>{
 for(const failure of ["explicit-text","missing-asset","lost-images","revoked"]){
   let receipt:ToolInteractionReceipt|undefined;
   const f=setup(async r=>{receipt=r;});
   const staged=await f.calls.stage(f.id,f.mount,"body","image.png","image/png",png,async()=>({
     asset:"ta_99b5607e-6d14-4c65-964a-749dcfe1c08d",read:async()=>{if(failure==="missing-asset")throw Error("ENOENT: private fixture path");return png;},discard:async()=>{}
   }));
   const image=f.calls.promote(f.id,f.mount,"body",staged.ref);
   const a={status:"submitted" as const,answers:[{fieldId:"body",images:[image]}]};
   if(failure==="explicit-text"){
     f.flags.images=false;
     assert.throws(()=>f.calls.offer(f.id,f.mount,a,"not-sent"),/unsupported_route/);
     assert.ok(f.calls.has(f.id));assert.equal(receipt,undefined);
     assert.throws(()=>f.calls.offer(f.id,f.mount,{status:"submitted",answers:[]},"empty"),/invalid_answer/);
     f.calls.remove(f.id,f.mount,"body",staged.ref);
     await f.calls.settle(f.id,f.calls.offer(f.id,f.mount,textAnswer,"explicit"));
     assert.deepEqual(await f.answer,textAnswer);
     assert.deepEqual(await f.bound.finish!({type:"result",text:"text only"}),[{type:"text",text:"text only"}]);
   }else{
     await f.calls.settle(f.id,f.calls.offer(f.id,f.mount,a,"accepted"));assert.deepEqual(await f.answer,a);
     if(failure==="revoked")f.flags.granted=false;if(failure==="lost-images")f.flags.images=false;
     const result=f.bound.finish!({type:"result",text:"never partial"});
     if(failure==="missing-asset")await assert.rejects(result,{message:"media_unavailable"});
     else await assert.rejects(result);
     assert.equal(receipt?.answer.status,"submitted");assert.equal(f.calls.has(f.id),false);
   }
   f.bound.close();
 }
});
test("dedicated entry never binds or starts on missing grant, changed install or aborted execution",async()=>{
 const b={kind:"toolInteraction",tool:{name:"capture"}} as Parameters<typeof runDedicatedInteraction>[0]["binding"];
 for(const state of ["no-port","not-granted","wrong-install","changed-during-check","aborted"]){
   let current=state!=="not-granted",binds=0;
   const ports=state==="no-port"?undefined:{verifyNativePluginTool:()=>current, verifyNativePluginToolInstall:async()=>{if(state==="changed-during-check")current=false;return state!=="wrong-install";}};
   await assert.rejects(runDedicatedInteraction({binding:b,args:{},callId:"denied",signal:state==="aborted"?AbortSignal.abort():undefined,
    ports:ports as Parameters<typeof runDedicatedInteraction>[0]["ports"], modelReady:()=>true,record:async()=>{},bind:()=>{binds++;return undefined;}}));
   assert.equal(binds,0,state);
 }
});
test("unverified encoders and custom registrations never advertise ordered images",()=>{
 const base={api:"anthropic-messages",provider:"anthropic",input:["text","image"]};
 const runtime=(registered=false)=>({getRegisteredProviderConfig:()=>registered,getRegisteredNativeProvider:()=>false}) as unknown as Parameters<typeof orderedInteractionRoute>[1];
 const check=(model:object|undefined,custom=false)=>orderedInteractionRoute(model as Parameters<typeof orderedInteractionRoute>[0],runtime(custom));
 assert.ok(check(base));assert.ok(!check(undefined));assert.ok(!check(base,true));
 for(const api of ["openai-responses","openai-completions","unknown"])assert.ok(!check({...base,api}));
 assert.ok(!check({...base,input:["text"]}));assert.ok(!check({...base,provider:"other"}));
});
