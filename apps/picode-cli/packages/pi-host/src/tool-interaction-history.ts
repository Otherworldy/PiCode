import {interactionSummarySchema, type InteractionSummary} from "@picode/shared/picode-protocol-v4";
import type {ToolInteractionReceipt} from "./tool-interaction-calls.js";

type Persisted = {version:1;interactionId:string;toolCallId:string;toolName:string;submissionKey:string;digest:string;proofHash:string;summary:InteractionSummary};
/** Keep correlation separately from the display projection; never persist a reusable ticket/image ref. */
export function persistentInteractionReceipt(r:ToolInteractionReceipt):Persisted {
 const assets=new Map(r.assets?.map(i=>[i.ref,i.asset]));
 const summary=interactionSummarySchema.parse({version:1,title:r.title,status:r.answer.status,delivery:"unconfirmed",
   fields:r.answer.status==="cancelled"?[]:r.answer.answers.map(a=>{
     const field=r.fields.find(f=>f.id===a.fieldId)!;
     return {label:field.label,...(a.text===undefined?{}:{text:a.text}),
       ...(a.selected?{selected:a.selected.map(id=>field.options!.find(o=>o.id===id)!.label)}:{}),
       ...(a.images?{images:a.images.map(i=>({ref:assets.get(i.ref),displayName:i.displayName,mime:i.mime}))}:{})};
   })});
 return {version:1,interactionId:r.interactionId,toolCallId:r.toolCallId,toolName:r.toolName,submissionKey:r.submissionKey,digest:r.digest,proofHash:r.proofHash,summary};
}
export function readInteractionReceipt(raw:unknown):Persisted|undefined{
 if(!raw || typeof raw!=="object")return;
 const r=raw as Partial<Persisted>;
 if(r.version!==1 || typeof r.toolCallId!=="string"||typeof r.toolName!=="string"||typeof r.interactionId!=="string"||!/^tiq_[a-f0-9-]{36}$/u.test(r.interactionId)||typeof r.submissionKey!=="string"||typeof r.digest!=="string"||typeof r.proofHash!=="string"||!/^[a-f0-9]{64}$/u.test(r.digest)||!/^[a-f0-9]{64}$/u.test(r.proofHash))return;
 const s=interactionSummarySchema.safeParse(r.summary);
 if(!s.success || s.data.delivery!=="unconfirmed")return;
 return {version:1,toolCallId:r.toolCallId,toolName:r.toolName,interactionId:r.interactionId,submissionKey:r.submissionKey,digest:r.digest,proofHash:r.proofHash,summary:s.data};
}
