import test from "node:test";
import assert from "node:assert/strict";
import { noisyPng } from "../test/fixtures/image-pipeline.js";
import { checkAnswerImage, ToolAnswerMedia, renderInteractionResult } from "./tool-interaction-media.js";

test("bounded signature and complete decode precede staging, not just the extension", async()=>{
 const valid=await noisyPng(251,251);
 assert.ok(valid.length>65536);
 await checkAnswerImage(valid,"image/png");
 // 真实桌面截图可能是宽矩形；校验解码不能把短边舍入到零。
 await checkAnswerImage(await noisyPng(560,228),"image/png");
 await assert.rejects(checkAnswerImage(valid,"image/jpeg"));
 await assert.rejects(checkAnswerImage(valid.subarray(0,48),"image/png"));
 const large=Buffer.from(valid); large.writeUInt32BE(1000000,16);
 await assert.rejects(checkAnswerImage(large,"image/png"),/dimensions/);
});
test("draft and committed image are not interchangeable; delivery binds field and preserves order", async()=>{
 const media=new ToolAnswerMedia(), a=await noisyPng(17,11), b=await noisyPng(19,13);
 const mount={instanceId:"page",attachmentId:"desktop",connectionGeneration:1};
 let live=true;
 const add=(field:string,bytes:Buffer)=>media.stage(mount,field,"same.png","image/png",bytes,()=>live,async()=>({asset:"internal",read:async()=>bytes,discard:async()=>{}}));
 const da=await add("a",a), db=await add("b",b);
 assert.throws(()=>media.promote({...mount,connectionGeneration:2},"a",da.ref));
 assert.throws(()=>media.promote(mount,"b",da.ref));
 const ia=media.promote(mount,"a",da.ref),ib=media.promote(mount,"b",db.ref);
 const request={version:1 as const,title:"Check",fields:["a","b"].map(id=>({id,label:"Field "+id,accepts:["image" as const]}))};
 const answer={status:"submitted" as const,answers:[{fieldId:"a",images:[ia]},{fieldId:"b",images:[ib]}]};
 media.accept(mount,answer);
 const render=(result:Parameters<typeof renderInteractionResult>[2])=>renderInteractionResult(request,answer,result,media,()=>live);
 const out=await render({type:"result",text:"Summary"});
 assert.deepEqual(out.map(v=>v.type==="text"?v.text:v.data),["Summary","Field a",a.toString("base64"),"Field b",b.toString("base64")]);
 const swapped=await render({type:"result",content:[{type:"imageRef",fieldId:"b",ref:ib.ref},{type:"text",text:"middle"},{type:"imageRef",fieldId:"a",ref:ia.ref}]});
 assert.deepEqual(swapped.filter(v=>v.type==="image").map(v=>v.data),[b.toString("base64"),a.toString("base64")]);
 await assert.rejects(render({type:"result",content:[{type:"imageRef",fieldId:"b",ref:ia.ref}]}));
 live=false;await assert.rejects(render({type:"result",text:""}),/unavailable/);
});
