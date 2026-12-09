import assert from "node:assert/strict";
import test from "node:test";
import {replayPiJsonl} from "./jsonl-history.js";
import {PiToV4Projector} from "./projector.js";
import {persistentInteractionReceipt} from "./tool-interaction-history.js";

test("only a receipt inside the matching branch execution becomes read-only history",()=>{
 const r=persistentInteractionReceipt({version:1,interactionId:"tiq_99b5607e-6d14-4c65-964a-749dcfe1c08d",toolCallId:"call",toolName:"capture",pluginId:"pkg",surfaceId:"form",title:"证据",fields:[{id:"a",label:"截图",accepts:["image"]}],answer:{status:"submitted",answers:[{fieldId:"a",images:[{ref:"ti_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",displayName:"evidence.png",mime:"image/png"}]}]},assets:[{ref:"ti_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",asset:"ta_99b5607e-6d14-4c65-964a-749dcfe1c08d"}],submissionKey:"check",digest:"a".repeat(64),proofHash:"b".repeat(64)});
 assert.ok(!JSON.stringify(r).includes('"ti_'));
 const head={type:"session",id:"s",cwd:"/repo"};
 const assistant={id:"aa",type:"message",parentId:null,message:{role:"assistant",content:[{type:"toolCall",id:"call",name:"capture",arguments:{}}]}};
 const accept={type:"custom",id:"receipt",parentId:"aa",customType:"picode-tool-interaction-accepted-v1",data:r};
 const end={id:"done",parentId:"receipt",type:"message",message:{role:"toolResult",toolCallId:"call",toolName:"capture",content:[{type:"text",text:"unrelated / 别去解析我"}]}};
 const get=(items:unknown[])=>{const events=replayPiJsonl(items.map(x=>JSON.stringify(x)).join("\n"));const p=new PiToV4Projector("s","epoch");p.replay(events);return p.getSnapshot().rows.window.find(r=>r.kind==="toolCall")?.interactionSummary;};
 assert.equal(get([head,assistant,accept])?.delivery,"unconfirmed");
 assert.equal(get([head,assistant,accept,end])?.delivery,"returned");
 assert.equal(get([head,assistant,accept,{...end,message:{...end.message,isError:true}}])?.delivery,"failed");
 assert.equal(get([head,assistant,accept,{...end,parentId:"aa"}]),undefined);
 assert.equal(get([head,assistant,{...accept,data:{...r,toolName:"another"}}]),undefined);
});