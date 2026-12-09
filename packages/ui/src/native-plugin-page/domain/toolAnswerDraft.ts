import type {FieldDraft} from "@picode/plugin-sdk/page";
import type {InteractionPageDraft, ToolInteractionRequest} from "@picode/shared";
export type LocalAnswerImage={key:string;field:string;name:string;file?:File;url:string;controller:AbortController;ref?:`td_${string}`;error?:boolean};
export interface AnswerDraftCheckpoint {
 values: FieldDraft[];
 images: {field:string;file:File}[];
}
export class AnswerDraft {
 readonly values=new Map<string,FieldDraft>();
 readonly images:LocalAnswerImage[]=[];
 revision=0;frozen=false;
 readonly recoverable: AnswerDraftCheckpoint["images"];
 constructor(readonly request:ToolInteractionRequest, previous?:AnswerDraftCheckpoint){
   this.recoverable=previous?.images.filter(i=>request.fields.some(f=>f.id===i.field&&f.accepts.includes("image")))??[];
   for(const value of previous?.values??[])this.edit({op:"draft",...value});
 }
 checkpoint():AnswerDraftCheckpoint{
   return {values:structuredClone([...this.values.values()]),images:[...this.recoverable,...this.images.flatMap(i=>i.file?[{field:i.field,file:i.file}]:[])]};
 }
 edit(raw:unknown){
   if(this.frozen||!raw||typeof raw!=="object")throw Error("stale_draft");
   const a=raw as Record<string,unknown>,f=this.request.fields.find(f=>f.id===a.fieldId);
   if(!f||a.op!=="draft"||Object.keys(a).some(k=>!["op","fieldId","selected","text"].includes(k)))throw Error("invalid_field");
   if(a.selected!==undefined && (!f.accepts.includes("choice")||!Array.isArray(a.selected)||a.selected.length>32||(!f.multiple&&a.selected.length>1)||new Set(a.selected).size!==a.selected.length||!a.selected.every(id=>f.options?.some(op=>op.id===id))))throw Error("invalid_choice");
   if(a.text!==undefined && (typeof a.text!=="string"||!f.accepts.includes("text")||a.text.length>65536))throw Error("invalid_text");
   const next:FieldDraft={fieldId:f.id,...(a.selected?.length?{selected:[...a.selected]}:{}),...(typeof a.text==="string"&&a.text.trim()?{text:a.text}:{})};
   const prior=this.values.get(f.id);
   this.values.set(f.id,next);
   if(new TextEncoder().encode(JSON.stringify([...this.values.values()])).length>65536){
     if(prior)this.values.set(f.id,prior);else this.values.delete(f.id);throw Error("draft_capacity");
   }
   this.revision++;
 }
 snapshot(){return {kind:"draft" as const,request:this.request,revision:this.revision,fields:this.request.fields.map(f=>({...this.values.get(f.id),fieldId:f.id,imageCount:this.images.filter(i=>i.field===f.id).length}))};}
 freeze(cancel:boolean):InteractionPageDraft{
   if(this.frozen)throw Error("frozen");
   if(cancel){this.frozen=true;return {status:"cancelled"};}
   if(this.recoverable.length||this.images.some(i=>!i.ref||i.error))throw Error("image_pending");
   const answers=this.request.fields.flatMap(f=>{
     const value=this.values.get(f.id),images=this.images.filter(i=>i.field===f.id).map(i=>i.ref!);
     if(!value?.text&&!value?.selected?.length&&!images.length){if(f.required)throw Error("required_field");return [];}
     return [{fieldId:f.id,...(value?.text?{text:value.text}:{}),...(value?.selected?.length?{selected:[...value.selected]}:{}),...(images.length?{images}:{})}];
   });
   this.frozen=true;return {status:"submitted",answers};
 }
}