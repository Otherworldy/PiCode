import {randomUUID} from "node:crypto";
import type {DatabaseSync,SQLOutputValue} from "node:sqlite";
import {decisionAnswerSchema,pluginDecisionRequestSchema,type PluginDecisionItem,type PluginDecisionReply} from "@picode/shared";
import type {PluginDecisionStorePort} from "@picode/contracts";
function item(r:Record<string,SQLOutputValue>):PluginDecisionItem {
 return {decisionRef:String(r.ref),businessKey:String(r.business_key),contentVersion:String(r.content_version),
 summary:String(r.summary),options:JSON.parse(String(r.options)),state:r.state as PluginDecisionItem["state"],
 ...(r.receipt?{receiptId:String(r.receipt),selected:String(r.choice)}:{})};
}
const unavailable={kind:"unavailable"} as const,conflict={kind:"conflict"} as const;
export function createPluginDecisionStore(db:DatabaseSync):PluginDecisionStorePort {
 function tx(authorize:()=>void,fn:()=>PluginDecisionReply){
  db.exec("begin immediate");
  try{authorize();const r=fn();authorize();db.exec("commit");return r;}catch(e){db.exec("rollback");throw e;}
 }
 const get=(owner:string,ref:string)=>db.prepare("select * from plugin_decision where owner=? and ref=?").get(owner,ref);
 const asReply=(r:ReturnType<typeof get>):PluginDecisionReply=>r?{kind:"decision",item:item(r)}:unavailable;
 return {
  async request(owner,raw,authorize){
   authorize();const input=pluginDecisionRequestSchema.safeParse(raw);if(!input.success)return {kind:"invalid_request"};
   const q=input.data;
   if(q.op==="get")return asReply(get(owner,q.decisionRef));
   if(q.op==="list"){
    const rows=db.prepare("select * from plugin_decision where owner=? and state='pending' and ref>? order by ref limit 17").all(owner,q.after??"");
    const items=rows.slice(0,16).map(item);return {kind:"pending",items,...(rows.length>16?{next:items[15]!.decisionRef}:{})};
   }
   return tx(authorize,()=>{
    if(q.op==="withdraw"){
     const r=get(owner,q.decisionRef);if(!r)return unavailable;if(r.content_version!==q.contentVersion)return conflict;
     db.prepare("update plugin_decision set state='withdrawn' where ref=? and state='pending'").run(q.decisionRef);return asReply(get(owner,q.decisionRef));
    }
    const options=JSON.stringify(q.options);
    const prior=db.prepare("select * from plugin_decision where owner=? and business_key=? and content_version=?").get(owner,q.businessKey,q.contentVersion);
    if(prior)return prior.summary===q.summary&&prior.options===options&&prior.replaces===(q.replaces??null)?asReply(prior):conflict;
    const pending=db.prepare("select ref from plugin_decision where owner=? and business_key=? and state='pending'").get(owner,q.businessKey);
    if(q.replaces!==pending?.ref)return conflict;
    if(pending)db.prepare("update plugin_decision set state='superseded' where ref=? and owner=?").run(pending.ref!,owner);
    const ref="pd_"+randomUUID();
    db.prepare("insert into plugin_decision(owner,ref,business_key,content_version,summary,options,replaces,state) values(?,?,?,?,?,?,?,'pending')").run(owner,ref,q.businessKey,q.contentVersion,q.summary,options,q.replaces??null);
    return asReply(get(owner,ref));
   });
  },
  async answer(owner,raw,authorize){
   const q=decisionAnswerSchema.safeParse(raw);if(!q.success)return {kind:"invalid_request"};
   const {decisionRef,contentVersion,optionId}=q.data;
   return tx(authorize,()=>{
    const r=get(owner,decisionRef);if(!r||r.content_version!==contentVersion)return unavailable;
    const data=item(r);if(!data.options.some(o=>o.id===optionId))return {kind:"invalid_request"};
    if(data.state!=="pending")return {kind:data.state==="answered"&&data.selected===optionId?"decision":"settled",item:data};
    db.prepare("update plugin_decision set state='answered',choice=?,receipt=? where owner=? and ref=? and content_version=? and state='pending'").run(optionId,randomUUID(),owner,decisionRef,contentVersion);
    return asReply(get(owner,decisionRef));
   });
  }
 };
}
