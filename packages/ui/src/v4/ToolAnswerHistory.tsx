import {useEffect,useState} from "react";
import type {InteractionSummary,ToolCallRow} from "@picode/shared/picode-protocol-v4";
import {useZCodeIntl} from "@/i18n/IntlProvider.js";
import type {ConversationRowRenderContext} from "./conversationRowContext.js";

type Image = NonNullable<InteractionSummary["fields"][number]["images"]>[number];
function HistoryImage({image,index,row,context}:{image:Image;index:number;row:ToolCallRow;context:ConversationRowRenderContext}){
 const {intl}=useZCodeIntl(),[url,setUrl]=useState<string>(),[missing,setMissing]=useState(false);
 const {sessionId,readAttachment}=context;
 useEffect(()=>{
   const controller=new AbortController();let temporary:string|undefined;
   setUrl(undefined);setMissing(false);
   if(!readAttachment||!sessionId||!row.entityId){setMissing(true);return;}
   void readAttachment({sessionId,ref:image.ref,target:{rowId:row.rowId,entityId:row.entityId},attachmentIndex:index,signal:controller.signal}).then(r=>{
     if(controller.signal.aborted)return;
     setUrl("url" in r?r.url:(temporary=URL.createObjectURL(new Blob([Uint8Array.from(r.bytes)],{type:r.mediaType}))));
   }).catch(()=>{if(!controller.signal.aborted)setMissing(true);});
   return()=>{controller.abort();if(temporary)URL.revokeObjectURL(temporary);};
 },[image.ref,index,row.entityId,row.rowId,sessionId,readAttachment]);
 return url?<img className="max-h-24 max-w-full object-contain" src={url} alt={image.displayName}/>:<span>{missing?intl.formatMessage({id:"plugin.answer.historyImageMissing"}):image.displayName}</span>;
}
export function ToolAnswerHistory({row,context}:{row:ToolCallRow;context:ConversationRowRenderContext}){
 const {intl}=useZCodeIntl(),s=row.interactionSummary;if(!s)return null;
 const status=s.status==="cancelled"?"cancelled":s.delivery;
 let index=0;
 return <section data-testid="tool-answer-history" className="space-y-1 rounded border border-border p-2 text-ui-sm">
   <strong>{s.title}</strong><span className="ms-2 text-foreground-subtle">{intl.formatMessage({id:"plugin.answer.history."+status})}</span>
   {s.fields.map((f,n)=><div key={n}><bdi>{f.label}</bdi>: <bdi className="whitespace-pre-wrap">{[...(f.selected??[]),f.text].filter(Boolean).join(" · ")}</bdi>
   {f.images?.map(i=><HistoryImage key={i.ref} image={i} index={index++} context={context} row={row}/>)}</div>)}</section>;
}
