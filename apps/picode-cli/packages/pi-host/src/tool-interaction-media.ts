import { createHash, randomUUID } from "node:crypto";
import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import { PROTOCOL_V4_LIMITS } from "@picode/shared/picode-protocol-v4";
import {
  matchesInteractionImages, TOOL_INTERACTION_LIMITS,
  type InteractionAnswerImage, type InteractionDraftImageRef, type InteractionImageMime,
  type ToolInteractionRequest, type ToolInteractionAnswer, type ToolInteractionResult,
} from "@picode/contracts";
import { piCoding } from "./pi-sdk.js";

const pixelLimit = 16_000_000;
function invalid(reason: string): never { throw Object.assign(new Error(reason), { code: reason }); }
function dimensions(w: number, h: number) {
  if (!w || !h || w > 8192 || h > 8192 || w*h > pixelLimit) invalid("invalid_dimensions");
  return w*h;
}
// 先检查真正的编码头，而不是按扩展名选择解码器；拒绝动画、多画布和越界尺寸。
function imageArea(b:Buffer, mime:InteractionImageMime):number {
  if (mime==="image/png" && b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])) &&
      b.length>=45 && b.readUInt32BE(8)===13 && b.toString("ascii",12,16)==="IHDR") {
    const area=dimensions(b.readUInt32BE(16),b.readUInt32BE(20)); let data=false;
    for(let i=8;i+12<=b.length;) {
      const n=b.readUInt32BE(i), type=b.toString("ascii",i+4,i+8);
      if(i+12+n>b.length || type==="acTL" || (type==="IHDR" && i!==8)) break;
      if(type==="IDAT") data=true;
      if(type==="IEND") { if(n===0 && i+12===b.length && data) return area; break; }
      i+=12+n;
    }
  }
  if(mime==="image/jpeg" && b.length>=12 && b.readUInt16BE(0)===0xffd8 && b.readUInt16BE(b.length-2)===0xffd9) {
    let area=0;
    for(let i=2;i+4<b.length;) {
      if(b[i++]!==255) break;
      while(i<b.length&&b[i]===255)i++;
      const marker=b[i++]; if(marker===0xda && area)return area;
      if(i+2>b.length)break;
      const n=b.readUInt16BE(i); if(n<2 || i+n>b.length)break;
      if(marker===0xc0||marker===0xc1||marker===0xc2) {
        if(n<8 || area)break;
        area=dimensions(b.readUInt16BE(i+5),b.readUInt16BE(i+3));
      }
      i+=n;
    }
  }
  if(mime==="image/webp" && b.length>=26 && b.toString("ascii",0,4)==="RIFF" &&
     b.readUInt32LE(4)+8===b.length && b.toString("ascii",8,12)==="WEBP") {
    let area=0, canvas=0;
    for(let i=12;i+8<=b.length;) {
      const kind=b.toString("ascii",i,i+4), n=b.readUInt32LE(i+4), off=i+8; if(off+n>b.length) return invalid("invalid_image");
      if(kind==="ANIM"||kind==="ANMF")return invalid("animated_image");
      if(kind==="VP8X") { if(i!==12||n!==10||((b[off]!&2)!==0)) return invalid("invalid_image");
        canvas=dimensions(b.readUIntLE(off+4,3)+1,b.readUIntLE(off+7,3)+1); }
      if(kind==="VP8 "||kind==="VP8L"){
        if(area) return invalid("invalid_image");
        if(kind==="VP8 " && n>=10 && b.readUIntBE(off+3,3)===0x9d012a)area=dimensions(b.readUInt16LE(off+6)&0x3fff,b.readUInt16LE(off+8)&0x3fff);
        else if(kind==="VP8L" && n>=5 && b[off]===0x2f){const v=b.readUInt32LE(off+1);area=dimensions((v&0x3fff)+1,((v>>>14)&0x3fff)+1);}
        else return invalid("invalid_image");
      }
      i=off+n+(n%2);
    }
    if(area && (!canvas||canvas===area))return area;
  }
  return invalid("invalid_image");
}
export async function checkAnswerImage(bytes: Uint8Array, mime: InteractionImageMime) {
  if(!bytes.length || bytes.length>PROTOCOL_V4_LIMITS.attachmentMaxBytes) invalid("image_too_large");
  const area=imageArea(Buffer.from(bytes.buffer,bytes.byteOffset,bytes.byteLength),mime);
  // 校验只解码，不缩放。强制缩到 1×1 会把宽截图的短边舍入为零，误拒可读图片。
  const decoded=await piCoding().resizeImage(bytes,mime,{maxWidth:8192,maxHeight:8192,maxBytes:Math.ceil(bytes.length/3)*4+1});
  if(!decoded || decoded.originalWidth*decoded.originalHeight!==area)invalid("invalid_image");
}
export type AnswerImageReservation = {readonly size:number;release():void};
type Mount = { instanceId:string; attachmentId:string; connectionGeneration:number };
export type AnswerMediaAsset={asset:string;read():Promise<Uint8Array>;discard():Promise<void>};
type Item={mount:Mount;field:string;size:number;digest:string;draft:InteractionDraftImageRef;image:InteractionAnswerImage;asset:AnswerMediaAsset};
const same=(a:Mount,b:Mount)=>a.instanceId===b.instanceId && a.attachmentId===b.attachmentId && a.connectionGeneration===b.connectionGeneration;
const hash=(v:Uint8Array)=>createHash("sha256").update(v).digest("hex");
const uid=()=>randomUUID().replaceAll("-","");
/** One instance per actual call. Only opaque references leave this owner. */
export class ToolAnswerMedia {
  private drafts=new Map<string,Item>(); private accepted=new Map<string,Item>();
  private readonly reservations=new Set<AnswerImageReservation>();
  private closed=false;
  reserveUpload(size:number):AnswerImageReservation{
    if(this.closed)invalid("stale_binding");
    if(!Number.isSafeInteger(size)||size<1||size>PROTOCOL_V4_LIMITS.attachmentMaxBytes)invalid("image_too_large");
    const held=[...this.reservations,...this.drafts.values()];
    if(held.length>=TOOL_INTERACTION_LIMITS.images || held.reduce((n,i)=>n+i.size,size)>PROTOCOL_V4_LIMITS.attachmentUploadMaxStagedBytes)invalid("media_capacity");
    const slot={size,release:()=>{this.reservations.delete(slot);}};
    this.reservations.add(slot);return slot;
  }
  private timers=new Map<string,NodeJS.Timeout>();
  async stage(mount:Mount,field:string,displayName:string,mime:InteractionImageMime,bytes:Uint8Array,current:()=>boolean,save:()=>Promise<AnswerMediaAsset>,slot=this.reserveUpload(bytes.length)) {
    const live=()=>!this.closed && this.reservations.has(slot) && current();
    try{
      if(!live()||slot.size!==bytes.length)invalid("stale_binding");
      if(!displayName.trim()||displayName.length>200||/[\\/\p{Cc}]/u.test(displayName))invalid("invalid_name");
      await checkAnswerImage(bytes,mime);
      if(!live())invalid("stale_binding");
      const digest=hash(bytes), asset=await save();
      if(!live()){await asset.discard();invalid("stale_binding");}
      const ref:InteractionDraftImageRef=`td_${uid()}`;
      this.drafts.set(ref,{mount:{...mount},field,size:bytes.length,digest,draft:ref,image:{ref:`ti_${uid()}`,mime,displayName},asset});
      const timer=setTimeout(()=>this.drop(ref),PROTOCOL_V4_LIMITS.attachmentUnreferencedTtlMs);timer.unref();this.timers.set(ref,timer);
      return {ref,mime,displayName};
    }finally{slot.release();}
  }
  promote(mount:Mount,field:string,ref:string):InteractionAnswerImage {
    const i=this.drafts.get(ref);
    if(!i||i.field!==field||!same(i.mount,mount))return invalid("invalid_image_ref");
    return {...i.image};
  }
  check(mount:Mount,answer:ToolInteractionAnswer):Item[]{
    return answer.status==="cancelled"?[]:answer.answers.flatMap(a=>(a.images??[]).map(img=>{
      const i=[...this.drafts.values()].find(it=>it.image.ref===img.ref);
      if(!i||!same(i.mount,mount)||i.field!==a.fieldId||i.image.mime!==img.mime||i.image.displayName!==img.displayName) return invalid("invalid_image_ref");
      return i;
    }));
  }
  reserve(items:Item[]){
    // 先摘除待提交资产的回收计时器，防止写入回执时断线或 TTL 到期删掉已答历史。
    for(const i of items){this.drafts.delete(i.draft);this.clearTimer(i.draft);}
    return {commit:()=>{
      if(!this.closed)for(const i of items)this.accepted.set(i.image.ref,i);
      for(const ref of this.drafts.keys())this.drop(ref);
    },rollback:()=>{for(const i of items){
      if(this.closed){void i.asset.discard().catch(()=>{});continue;}
      this.drafts.set(i.draft,i);
      const timer=setTimeout(()=>this.drop(i.draft),PROTOCOL_V4_LIMITS.attachmentUnreferencedTtlMs);timer.unref();this.timers.set(i.draft,timer);
    }}};
  }
  accept(mount:Mount,answer:ToolInteractionAnswer) {this.reserve(this.check(mount,answer)).commit();}
  remove(mount:Mount,field:string,ref:string){this.promote(mount,field,ref);this.drop(ref);}
  releaseMount(mount:Mount){for(const i of this.drafts.values())if(same(i.mount,mount))this.drop(i.draft);}
  private clearTimer(ref:string){clearTimeout(this.timers.get(ref));this.timers.delete(ref);}
  private drop(ref:string){this.clearTimer(ref);const i=this.drafts.get(ref);this.drafts.delete(ref);if(i)void i.asset.discard().catch(()=>{});}
  close(){this.closed=true;this.reservations.clear();for(const ref of this.drafts.keys())this.drop(ref);this.accepted.clear();}
  async read(field:string,ref:string,current:()=>boolean):Promise<ImageContent>{
    const i=this.accepted.get(ref);if(!i||i.field!==field||!current())return invalid("media_unavailable");
    // 文件读取异常可能含有本地路径；原工具只应知道这张已确认图片不能交付。
    const bytes=await i.asset.read().catch(()=>invalid("media_unavailable"));
    if(this.closed||!current()||bytes.length!==i.size||hash(bytes)!==i.digest)return invalid("media_unavailable");
    return {type:"image",mimeType:i.image.mime,data:Buffer.from(bytes).toString("base64")};
  }
}

export async function renderInteractionResult(request:ToolInteractionRequest,answer: ToolInteractionAnswer,result:ToolInteractionResult,media:ToolAnswerMedia,current:()=>boolean):Promise<(ImageContent|TextContent)[]> {
  if(!matchesInteractionImages(answer,result))invalid("invalid_interaction_result");
  const blocks=result.content??[{type:"text" as const,text:result.text},...(answer.status==="submitted"?answer.answers.flatMap(a=>(a.images??[]).map(i=>({type:"imageRef" as const,fieldId:a.fieldId,ref:i.ref}))):[])];
  const out:(ImageContent|TextContent)[]=[];
  for(const block of blocks){if(block.type==="text"){out.push({...block});continue;}
    const field=request.fields.find(f=>f.id===block.fieldId);
    if(!field||!current())return invalid("media_unavailable");
    out.push({type:"text",text:field.label},await media.read(field.id,block.ref,current));
  }
  if(blocks.some(b=>b.type==="imageRef")&&!current())invalid("media_unavailable");
  return out;
}
