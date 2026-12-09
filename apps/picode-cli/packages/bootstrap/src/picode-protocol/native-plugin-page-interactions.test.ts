import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {test} from "node:test";
import {ExtensionUiHost} from "@picode/pi-host";
import type {InteractionPageIntent} from "@picode/shared";
import {PROTOCOL_V4_LIMITS as limits} from "@picode/shared/picode-protocol-v4";
import {PageToolInteractions} from "./native-plugin-page-interactions.js";

const png=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4AWP4DwQACfsD/c8LaHIAAAAASUVORK5CYII=","base64");
function setup(){
 const scope={sessionId:"s",workspaceKey:"w",pluginId:"p",surfaceId:"form",generation:"install"};
 const calls=new ExtensionUiHost(undefined,scope).toolInteractions;
 let images=true,writes=0,deletes=0;
 const bound=calls.bind({...scope,toolName:"capture",toolCallId:"call",authorize:()=>"available",allowsImages:()=>images,record:async()=>{}},()=>{});
 const wait=bound.handle.request({version:1,title:"Evidence",fields:["a","b"].map(id=>({id,label:"Same",accepts:["text","image"]}))});
 const mount={...scope,interactionId:calls.pending()[0]!.interactionId,attachmentId:"D",connectionGeneration:1,instanceId:"page",isCurrent:()=>true};
 const page=new PageToolInteractions({calls:(key,s)=>key===scope.workspaceKey&&s===scope.sessionId?calls:undefined,
   save:async(_w,_s,{bytes})=>({asset:"saved-"+(++writes),read:async()=>bytes,discard:async()=>{deletes++;}})});
 const request=(intent:InteractionPageIntent,m=mount)=>page.request(m,intent);
 const begin=(uploadId:string,totalBytes=png.length)=>({op:"begin" as const,fieldId:"a",uploadId,fileName:"same.png",mime:"image/png" as const,totalBytes,totalChunks:Math.ceil(totalBytes/(384*1024)),checksum:"sha256:"+createHash("sha256").update(png).digest("hex")});
 const chunk=(uploadId:string)=>({op:"chunk" as const,uploadId,fieldId:"a",chunkIndex:0,dataBase64:png.toString("base64")});
 const terminal=(op:"commit"|"abort",uploadId:string)=>({op,uploadId,fieldId:"a"});
 const finish=async()=>{bound.close();await wait.catch(()=>{});page.drop(mount);};
 return {request,begin,chunk,terminal,finish,mount,page,calls,get writes(){return writes;},get deletes(){return deletes;},setImages:(v:boolean)=>{images=v;}};
}
test("staging and finished drafts share one call budget; failed, aborted and expired uploads release it",async t=>{
 t.mock.timers.enable({apis:["Date","setTimeout"],now:1000});
 const f=setup(); t.after(f.finish);
 const {request,begin,chunk,terminal}=f;
 for(let n=0;n<3;n++)assert.equal((await request(begin("big"+n,limits.attachmentMaxBytes))).kind,"stage");
 assert.deepEqual(await request(begin("too-much",limits.attachmentMaxBytes)),{kind:"unavailable",code:"media_capacity"});
 for(let n=0;n<3;n++)assert.equal((await request(terminal("abort","big"+n))).kind,"ok");
 await request(begin("photo"));await request(chunk("photo"));
 const kept=await request(terminal("commit","photo"));
 assert.equal(kept.kind,"stage",JSON.stringify(kept));assert.ok(kept.ref);
 for(let n=0;n<7;n++)assert.equal((await request(begin("small"+n))).kind,"stage");
 assert.deepEqual(await request(begin("ninth")),{kind:"unavailable",code:"media_capacity"});
 assert.deepEqual(await request({op:"review",submissionKey:"new",answer:{status:"submitted",answers:[]}}),{kind:"unavailable",code:"upload_pending"});
 assert.equal((await request(terminal("commit","small0"))).kind,"unavailable");
 assert.equal((await request(begin("replacement"))).kind,"stage");
 t.mock.timers.tick(Math.max(limits.attachmentUploadTtlMs,limits.attachmentUnreferencedTtlMs)+1);
 assert.equal((await request(chunk("small1"))).kind,"unavailable");
 assert.equal(f.deletes,1);
 assert.equal((await request(begin("after-expiry"))).kind,"stage");
});
test("pending transfers and references never move between mounts, fields or sessions",async t=>{
 const f=setup();t.after(f.finish);
 const {request,begin,chunk,terminal,mount}=f;
 await request(begin("first"));assert.equal((await request({...chunk("first"),fieldId:"b"})).kind,"unavailable");
 assert.equal((await request(chunk("first"),{...mount,sessionId:"other"})).kind,"unavailable");
 await request(chunk("first"));
 const other={...mount,attachmentId:"M",instanceId:"page2",connectionGeneration:2};
 assert.equal((await request(terminal("commit","first"),other)).kind,"unavailable");
 const done=await request(terminal("commit","first"));assert.equal(done.kind,"stage");assert.ok(done.ref);
 const answer={op:"review" as const,submissionKey:"submit",answer:{status:"submitted" as const,answers:[{fieldId:"a",images:[done.ref]}]}};
 assert.equal((await request(answer,other)).kind,"unavailable");
 f.setImages(false);assert.equal((await request(answer)).kind,"unavailable");assert.ok(f.calls.has(mount.interactionId));
 f.setImages(true);assert.equal((await request(answer)).kind,"offer");
 f.page.drop(mount);assert.equal(f.deletes,1);assert.equal((await request(answer,other)).kind,"unavailable");
});
