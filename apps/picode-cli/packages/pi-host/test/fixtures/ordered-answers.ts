import assert from "node:assert/strict";
import {createServer} from "node:http";
import {once} from "node:events";
import type {TestContext} from "node:test";
import {normalizeContext, type Context, type Model} from "@earendil-works/pi-ai";
import {streamSimple} from "@earendil-works/pi-ai/api/anthropic-messages";
import {decode} from "jpeg-js";
import {PNG} from "pngjs";
import {ToolAnswerMedia,renderInteractionResult} from "../../src/tool-interaction-media.js";
import {normalizeIncomingImages} from "../../src/image-ingestion.js";
import {noisyPng} from "./image-pipeline.js";

export async function verifyOrderedAnswers(t:TestContext){
 const originals=await Promise.all([noisyPng(690,690,"red"),noisyPng(690,690,"blue")]);
 const captured:Record<string,any>[]=[];
 const server=createServer(async(req,res)=>{
   const chunks=[];for await(const c of req)chunks.push(c);captured.push(JSON.parse(Buffer.concat(chunks).toString()));
   // 本地供应商只记录实际 HTTP 请求，禁止 SDK 重试，不声称模型理解了内容。
   res.writeHead(400,{"content-type":"application/json"}).end(JSON.stringify({type:"error",error:{type:"invalid_request_error",message:"captured"}}));
 });
 server.listen(0,"127.0.0.1");await once(server,"listening");t.after(()=>{server.closeAllConnections();server.close();});
 const port=(server.address() as {port:number}).port, api="anthropic-messages", provider="anthropic",toolName="capture_evidence",toolCallId="call_evidence";
 const model:Model<typeof api>={provider,api,id:"offline-visual",name:"test",baseUrl:"http://127.0.0.1:"+port,reasoning:false,input:["text","image"],cost:{input:0,output:0,cacheRead:0,cacheWrite:0},contextWindow:100000,maxTokens:100};
 const media=new ToolAnswerMedia(),mount={instanceId:"one",attachmentId:"desktop",connectionGeneration:1};
 const fields=["first","second"].map(id=>({id,label:id,accepts:["image" as const]}));
 const answers=await Promise.all(fields.map(async(f,i)=>{
   const bytes=originals[i]!,img=await media.stage(mount,f.id,"evidence.png","image/png",bytes,()=>true,async()=>({asset:f.id,read:async()=>bytes,discard:async()=>{}}));
   return {fieldId:f.id,images:[media.promote(mount,f.id,img.ref)]};
 }));
 const answer={status:"submitted" as const,answers};
 media.accept(mount,answer);
 const out=await renderInteractionResult({version:1,title:"Evidence",fields},answer,{type:"result",content:answers.map(a=>({type:"imageRef",fieldId:a.fieldId,ref:a.images[0]!.ref}))},media,()=>true);
 for(const enabled of [false,true]){
   const content=await normalizeIncomingImages(out,{enabled,resizeOptions:{maxWidth:380,maxHeight:380}});
   const messages:Context["messages"]=[{role:"user",content:"Check",timestamp:1},{role:"assistant",api,provider,model:model.id,content:[{type:"toolCall",id:toolCallId,name:toolName,arguments:{}}],usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{...model.cost,total:0}},stopReason:"toolUse",timestamp:2},{role:"toolResult",toolCallId,toolName,isError:false,content,timestamp:3}];
   await streamSimple(model,normalizeContext({messages}),{apiKey:"test-only",maxRetries:0,signal:AbortSignal.timeout(8000)}).result();
   const body=captured.at(-1)!;
   assert.deepEqual(body.messages.map((m:any)=>m.role),["user","assistant","user"]);
   const [r]=body.messages.at(-1).content;assert.equal(r.type,"tool_result");assert.equal(r.tool_use_id,toolCallId);
   const blocks=r.content.filter((v:any)=>v.type==="image"||fields.some(f=>f.label===v.text));
   assert.deepEqual(blocks.map((i:any)=>i.type==="image"?"image":i.text),["first","image","second","image"]);
   for(const [n,b] of [blocks[1],blocks[3]].entries()){
     const bytes=Buffer.from(b.source.data,"base64");if(!enabled)assert.deepEqual(bytes,originals[n]);else assert.notDeepEqual(bytes,originals[n]);
     const bitmap=b.source.media_type==="image/png"?PNG.sync.read(bytes):decode(bytes);
     if(enabled)assert.ok(bitmap.width<=380);
     const pixel=4*(6*bitmap.width+6);assert.ok(bitmap.data[pixel+(n===0?0:2)]!>215 && bitmap.data[pixel+(n===0?2:0)]!<45);
   }
 }
 assert.equal(captured.length,2);media.close();
}
