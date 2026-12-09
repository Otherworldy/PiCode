import {isInteractionDraftImageRef,type InteractionDraftImageRef,type InteractionImageMime} from "@picode/contracts";
import type {AnswerMediaAsset,ToolInteractionCalls,ToolInteractionMount} from "@picode/pi-host";
import type {InteractionPageIntent,InteractionPageReply} from "@picode/shared";
import {PROTOCOL_V4_LIMITS,v4AttachmentBeginParamsSchema,v4AttachmentChunkParamsSchema} from "@picode/shared/picode-protocol-v4";
import {AttachmentUploadRegistry} from "../picode-protocol-v4/attachment-upload-registry.js";

export interface PageInteractionPorts {
  calls(workspaceKey:string,sessionId:string):ToolInteractionCalls|undefined;
  save(workspaceKey:string,sessionId:string,input:{bytes:Uint8Array;mime:string;fileName:string}):Promise<AnswerMediaAsset>;
}
type Transfer={mount:ToolInteractionMount;field:string;mime:InteractionImageMime;slot:ReturnType<ToolInteractionCalls["reserveUpload"]>;expires:number;ref?:InteractionDraftImageRef};
const key=(page:string,upload:string)=>JSON.stringify([page,upload]);
const unavailable=(code="stale_binding")=>({kind:"unavailable",code}) as const;

/** Private client media endpoint. Page scripts cannot stage bytes, ask for a review token or confirm. */
export class PageToolInteractions {
 private readonly transfers=new Map<string,Transfer>();
 private timer?:NodeJS.Timeout;
 private readonly uploads=new AttachmentUploadRegistry({now:()=>Date.now(),putSessionAttachment:async(sessionId,input,{connectionId,uploadId})=>{
   const t=this.transfers.get(key(connectionId,uploadId));
   const calls=t&&this.ports?.calls(t.mount.workspaceKey,sessionId);
   if(!t||!calls||!this.ports)throw Error("stale_binding");
   const m=t.mount;
   const img=await calls.stage(m.interactionId,m,t.field,input.fileName,t.mime,input.bytes,()=>this.ports!.save(m.workspaceKey,sessionId,input),t.slot);
   return {ref:img.ref};
 }});
 constructor(readonly ports?:PageInteractionPorts){}
 private forget(k:string,t:Transfer){
   if(this.transfers.get(k)!==t)return;
   this.transfers.delete(k);t.slot.release();
   if(!this.transfers.size){clearTimeout(this.timer);this.timer=undefined;}
 }
 private prune(now:number){
   for(const [k,t] of this.transfers)if(t.expires<=now)this.forget(k,t);
   this.uploads.pruneExpired();
 }
 private arm(){
   if(this.timer||!this.transfers.size)return;
   const next=Math.min(...Array.from(this.transfers.values(),t=>t.expires));
   this.timer=setTimeout(()=>{this.timer=undefined;this.prune(Date.now());this.arm();},Math.max(1,next-Date.now()));
   this.timer.unref();
 }
 drop(m:ToolInteractionMount){
   for(const [k,t] of this.transfers)if(t.mount.instanceId===m.instanceId)this.forget(k,t);
   this.uploads.clearConnection(m.instanceId);
   this.ports?.calls(m.workspaceKey,m.sessionId)?.detach(m.interactionId,m);
 }
 async request(m:ToolInteractionMount,intent:InteractionPageIntent):Promise<InteractionPageReply>{
  try{
   const c=this.ports?.calls(m.workspaceKey,m.sessionId),id=m.interactionId;
   if(!c||!m.isCurrent())return unavailable();
   const request=c.declaration(id,m);
   if(intent.op==="read")return {kind:"declaration",request,images:c.images(id,m)};
   const now=Date.now();
   this.prune(now);
   if(intent.op==="review"){
     if(intent.answer.status==="submitted"&&[...this.transfers.values()].some(t=>t.mount.instanceId===m.instanceId&&!t.ref))return unavailable("upload_pending");
     const a=intent.answer;
     const answer=a.status==="cancelled"?a:{status:"submitted" as const,answers:a.answers.map(({images,...rest})=>({...rest,...(images?{images:images.map(ref=>c.promote(id,m,rest.fieldId,ref))}:{})}))};
     return {kind:"offer",proof:c.offer(id,m,answer,intent.submissionKey)};
   }
   if(intent.op==="remove"){c.remove(id,m,intent.fieldId,intent.ref);return {kind:"ok"};}
   const common={sessionId:m.sessionId,connectionId:m.instanceId,uploadId:intent.uploadId};
   const k=key(m.instanceId,intent.uploadId);
   let t=this.transfers.get(k);
   if(t&&t.field!==intent.fieldId)return unavailable("invalid_field");
   if(intent.op==="abort"){
     if(t){
       try{await this.uploads.abort(common);if(t.ref)c.remove(id,m,t.field,t.ref);}
       finally{this.forget(k,t);}
     }
     return {kind:"ok"};
   }
   if(!c.images(id,m)||!request.fields.some(f=>f.id===intent.fieldId&&f.accepts.includes("image")))return unavailable("unsupported_route");
   const expires=now+PROTOCOL_V4_LIMITS.attachmentUploadTtlMs;
   if(intent.op==="begin"){
     const {op,fieldId,...rest}=intent;const p=v4AttachmentBeginParamsSchema.parse({...common,...rest});
     const slot=t?.slot??c.reserveUpload(id,m,fieldId,p.totalBytes);
     try{
       const r=this.uploads.begin(p);
       if(r.state==="committed"){
         if(!t || t.ref!==r.ref){slot.release();return unavailable("upload_missing");}
         c.promote(id,m,fieldId,r.ref);
       }
       t??={mount:m,field:fieldId,mime:intent.mime,slot,expires};
       t.expires=expires;this.transfers.set(k,t);this.arm();
       return {kind:"stage",nextChunkIndex:r.nextChunkIndex,...(r.state==="committed"&&isInteractionDraftImageRef(r.ref)?{ref:r.ref}:{})};
     }catch(error){if(!t)slot.release();throw error;}
   }
   if(!t)return unavailable("upload_missing");
   t.expires=expires;
   if(intent.op==="chunk"){
     const r=this.uploads.chunk(v4AttachmentChunkParamsSchema.parse({...common,chunkIndex:intent.chunkIndex,dataBase64:intent.dataBase64}));
     return {kind:"stage",nextChunkIndex:r.nextChunkIndex};
   }
   try{
     const r=await this.uploads.commit(common);
     if(!isInteractionDraftImageRef(r.ref)||!m.isCurrent())return unavailable();
     c.promote(id,m,t.field,r.ref);
     t.ref=r.ref;
     return {kind:"stage",nextChunkIndex:0,ref:r.ref};
   }catch(error){
     // 校验或提交失败只丢本次上传；立即归还预算，不能阻塞用户修正草稿。
     await this.uploads.abort(common);this.forget(k,t);throw error;
   }
  }catch(e){
    const code=(e as {code?:unknown})?.code;
    return unavailable(typeof code==="string"&&/^[a-z_]{1,48}$/.test(code)?code:"invalid_request");
  }
 }
}
