import assert from "node:assert/strict";
import {test} from "node:test";
import {NativePluginModelCompletionGate} from "./native-plugin-model-complete.js";
const schema={type:"object",properties:{items:{type:"array",items:{type:"string"}}},required:["items"],additionalProperties:false};
const req={providerId:"local",modelId:"fixture",prompt:"extract",version:2,op:"completeObject",schema};
const scope={pluginId:"p",workspaceKey:"w",authorize(){}};
test("validates before and after exactly one model call, rejects prose, missing and extra fields",async()=>{
 let calls=0,text='{"items":["one"]}';
 const gate=new NativePluginModelCompletionGate({completePrompt:async()=>{calls++;return text;}});
 for(const bad of [{$ref:"https://example.invalid"}, {...schema,additionalProperties:true},{...schema,required:["oops"]}]){
  await assert.rejects(gate.execute({...scope,request:{...req,schema:bad}}),{code:"invalid_schema"});
 }
 assert.equal(calls,0);assert.deepEqual(await gate.execute({...scope,request:req}),{providerId:"local",modelId:"fixture",object:{items:["one"]}});
 for(text of ['{}','{"items":[42]}','{"items":[],"extra":1}','prefix {"items":[]}']){
  await assert.rejects(gate.execute({...scope,request:req}),{code:"invalid_output"});
 }
 assert.equal(calls,5);
});
test("text and object share one slot, cancellation and revocation suppress late objects",async()=>{
 let ready!:()=>void,finish!:()=>void;const entered=new Promise<void>(r=>ready=r),waiting=new Promise<void>(r=>finish=r);
 let calls=0;const gate=new NativePluginModelCompletionGate({maxRequestsPerWindow:1,completePrompt:async()=>{calls++;ready();await waiting;return '{"items":[]}';}});
 const abort=new AbortController();const pending=gate.execute({...scope,request:req,signal:abort.signal});await entered;
 await assert.rejects(gate.execute({...scope,request:{providerId:"x",modelId:"y",prompt:"p"}}),{code:"concurrency_limit"});
 abort.abort();finish();await assert.rejects(pending,{code:"aborted"});
 await assert.rejects(gate.execute({...scope,request:req}),{code:"rate_limited"});assert.equal(calls,1);
 let valid=true;
 const revoked=new NativePluginModelCompletionGate({completePrompt:async()=>{valid=false;return '{"items":[]}';}});
 await assert.rejects(revoked.execute({...scope,authorize(){if(!valid)throw Error("revoked");},request:req}),{code:"capability_denied"});
});
test("unsupported model is distinct and never repaired",async()=>{
 let attempts=0;const gate=new NativePluginModelCompletionGate({completePrompt:async()=>{attempts++;throw Object.assign(Error("Unknown output mode"),{code:"unsupported_model"});}});
 await assert.rejects(gate.execute({...scope,request:req}),{code:"unsupported_model"});assert.equal(attempts,1);
});
