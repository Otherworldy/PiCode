import {useCallback,useEffect,useMemo,useRef,useState,type ReactNode} from "react";
import {createUuid} from "@picode/shared";
import type {InteractionPageIntent,InteractionPageReply,InteractionPageOffer,InteractionPageDraft} from "@picode/shared";
import {answerPageAction} from "../domain/guiBridgeInteraction.js";
import {Button} from "@/components/ui/button.js";
import {useServices} from "@/hooks/useServices.js";
import {useZCodeIntl} from "@/i18n/IntlProvider.js";
import type {NativePluginPageGuiBridgeConfig} from "../contract.js";
import {AnswerDraft,type AnswerDraftCheckpoint,type LocalAnswerImage} from "../domain/toolAnswerDraft.js";
import type {OpenedEmbeddedPluginPage} from "./openNativePluginPageInstance.js";
import {uploadAnswerFile} from "./interactionAnswerUpload.js";

export function ToolAnswerControl({localDraft,page,workspacePath,workspaceIdentity,sessionId,confirm,frame}:{localDraft:{current:AnswerDraftCheckpoint|undefined};page:OpenedEmbeddedPluginPage;workspacePath:string;workspaceIdentity?:string;sessionId:string;confirm(proof:InteractionPageOffer):Promise<boolean>;frame(config:NativePluginPageGuiBridgeConfig):ReactNode}){
 const {nativePluginPageService:service,nativePluginGuiService:gui}=useServices(),{intl}=useZCodeIntl();
 const workspace=useMemo(()=>({workspacePath,workspaceIdentity}),[workspacePath,workspaceIdentity]);
 const control=useCallback(async(intent:InteractionPageIntent):Promise<InteractionPageReply>=>{
   const r=await service?.control({kind:"interactionPage",workspace,instanceId:page.binding.instanceId,intent});
   if(r?.status!=="interactionPage")throw Error("unavailable");return r.reply;
 },[service,workspace,page]);
 const [d,setDraft]=useState<AnswerDraft>(),[enabled,setEnabled]=useState(false),[error,setError]=useState(false);
 const [offer,setOffer]=useState<{proof:InteractionPageOffer;answer:InteractionPageDraft}>(),[busy,setBusy]=useState(false);
 const [,refresh]=useState(0),update=useCallback(()=>refresh(n=>n+1),[]),active=useRef(false);
 const nodes=useRef(new Map<string,HTMLElement>());
 useEffect(()=>{active.current=true;let own:AnswerDraft|undefined,live=true;void control({op:"read"}).then(r=>{
   if(!live)return;if(r.kind!=="declaration")throw Error("unavailable");own=new AnswerDraft(r.request,localDraft.current);setDraft(own);setEnabled(r.images);
 }).catch(()=>{if(live)setError(true);});
 return()=>{live=false;active.current=false;if(own)localDraft.current=own.checkpoint();for(const i of own?.images??[]){i.controller.abort();URL.revokeObjectURL(i.url);}};
 },[control,localDraft]);
 const review=useCallback(async(cancel=false)=>{
   if(!d||d.frozen)return false;
   try{
     const answer=d.freeze(cancel);setBusy(true);setError(false);update();
     const r=await control({op:"review",answer,submissionKey:createUuid()});
     if(!active.current)return false;
     if(r.kind!=="offer"){
       if(r.kind==="unavailable"&&r.code==="unsupported_route")setEnabled(false);
       throw Error("review_failed");
     }
     setOffer({proof:r.proof,answer});return true;
   }catch{if(active.current){d.frozen=false;setError(true);}return false;}
   finally{if(active.current)setBusy(false);}
 },[control,d,update]);
 const action=useCallback(async(raw:unknown)=>{
   const before=d?.revision;
   const reply=await answerPageAction(active.current?d:undefined,raw,id=>{
     const node=nodes.current.get(id);if(!enabled||!node)return false;node.focus();return true;
   },review);
   if(active.current && before!==d?.revision){setError(false);update();}
   return reply;
 },[d,enabled,review,update]);
 const config=useMemo(()=>gui&&({service:gui,surfaceId:page.binding.contributionId,sessionId,workspace,queryApi:page.queryApi,interaction:action}),[gui,page,workspace,sessionId,action]);
 const add=async(field:string,file:File)=>{
   if(!d||!enabled||d.frozen||d.images.length+d.recoverable.length>=8 || file.size>20*1024*1024 || !["image/png","image/jpeg","image/webp"].includes(file.type)){setError(true);return;}
   const item:LocalAnswerImage={field,file,name:file.name||"image",key:createUuid(),url:URL.createObjectURL(file),controller:new AbortController()};
   d.images.push(item);d.revision++;update();
   try{item.ref=await uploadAnswerFile(file,field,sessionId,control,item.controller.signal);
     if(!d.images.includes(item)&&active.current)await control({op:"remove",fieldId:field,ref:item.ref});
   }catch{item.error=true;}finally{if(active.current)update();}
 };
 const remove=(item:LocalAnswerImage)=>{if(!d||d.frozen)return;item.controller.abort();d.images.splice(d.images.indexOf(item),1);URL.revokeObjectURL(item.url);d.revision++;update();
   if(item.ref)void control({op:"remove",fieldId:item.field,ref:item.ref}).catch(()=>setError(true));};
 const msg=(id:string)=>intl.formatMessage({id});
 return <section className="max-h-[75vh] overflow-auto space-y-2 rounded-lg border border-border bg-surface p-3 text-ui-sm" data-testid="tool-answer">
   <h3 className="font-medium">{d?.request.title}</h3>
   {d&&config&&frame(config)}
   {d?.request.fields.filter(f=>f.accepts.includes("image")).map(f=><div key={f.id} ref={n=>{if(n)nodes.current.set(f.id,n);else nodes.current.delete(f.id);}} tabIndex={0} data-answer-field={f.id}
     className="rounded border border-border p-2" onPaste={ev=>{if(!ev.nativeEvent.isTrusted||!enabled||d.frozen)return;const files=Array.from(ev.clipboardData.files);if(files.length){ev.preventDefault();for(const file of files)void add(f.id,file);}}}>
     <label>{f.label}<span className="block text-foreground-subtle">{msg(enabled?"plugin.answer.paste":"plugin.answer.noImages")}</span>
     <input type="file" accept="image/png,image/jpeg,image/webp" multiple disabled={!enabled||d.frozen} onChange={e=>{const files=Array.from(e.currentTarget.files??[]);e.currentTarget.value="";if(e.nativeEvent.isTrusted)for(const file of files)void add(f.id,file);}} /></label>
     {d.recoverable.filter(i=>i.field===f.id).map((i,n)=><div key={n} className="flex items-center gap-2"><bdi>{i.file.name}</bdi>
       <Button disabled={d.frozen||!enabled} onClick={ev=>{if(!ev.nativeEvent.isTrusted)return;d.recoverable.splice(d.recoverable.indexOf(i),1);void add(i.field,i.file);update();}}>{msg("plugin.answer.rebind")}</Button>
       <Button disabled={d.frozen} variant="ghost" onClick={()=>{d.recoverable.splice(d.recoverable.indexOf(i),1);update();}}>{msg("plugin.answer.remove")}</Button>
     </div>)}
     {d.images.filter(i=>i.field===f.id).map(i=><div key={i.key} className="inline-flex items-center gap-1"><img className="max-h-24 max-w-32 object-contain" src={i.url} alt={i.name}/><span>{i.error?msg("plugin.answer.imageError"):!i.ref?msg("plugin.answer.uploading"):i.name}</span><Button size="sm" variant="ghost" disabled={d.frozen} onClick={()=>remove(i)}>{msg("plugin.answer.remove")}</Button></div>)}
   </div>)}
   {offer&&d&&<div aria-live="polite" className="rounded border border-border p-2">
    <strong>{msg(offer.answer.status==="cancelled"?"plugin.answer.cancelReview":"plugin.answer.review")}</strong>
    {offer.answer.status==="submitted"&&offer.answer.answers.map(a=>{const f=d.request.fields.find(f=>f.id===a.fieldId)!;return <div key={a.fieldId}><bdi>{f.label}</bdi>: <bdi className="whitespace-pre-wrap">{[...(a.selected??[]).map(id=>f.options?.find(o=>o.id===id)?.label),a.text].filter(Boolean).join(" · ")}</bdi>{a.images?.map(ref=>{const i=d.images.find(img=>img.ref===ref);return i&&<img key={ref} src={i.url} alt={i.name} className="inline max-h-20 max-w-28"/>;})}</div>;})}
   </div>}
   <div className="flex flex-wrap gap-2">
    {offer?<><Button disabled={busy} onClick={async ev=>{if(!ev.nativeEvent.isTrusted||busy)return;setBusy(true);try{if(!await confirm(offer.proof))setError(true);}catch{setError(true);}finally{if(active.current)setBusy(false);}}}>{msg("plugin.answer.confirm")}</Button>
    <Button variant="ghost" disabled={busy} onClick={()=>{if(d)d.frozen=false;setOffer(undefined);}}>{msg("plugin.answer.edit")}</Button></>:
    <><Button disabled={!d||busy||!!d.recoverable.length||d.images.some(i=>!i.ref)} onClick={()=>void review()}>{msg("plugin.answer.review")}</Button>
    <Button variant="ghost" disabled={!d||busy} onClick={()=>void review(true)}>{msg("plugin.answer.cancel")}</Button></>}
   </div>{error&&<p role="alert">{msg("plugin.answer.error")}</p>}
 </section>;
}