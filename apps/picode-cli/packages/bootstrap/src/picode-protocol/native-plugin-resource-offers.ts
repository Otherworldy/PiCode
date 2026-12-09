import {randomUUID} from "node:crypto";
import type {ManualActionReply,ResourceDestination,ResourceIntent,ResourceReply,ResourceSelection} from "@picode/shared";
export interface ResourceProof {
 version:string;label:string;destination?:ResourceDestination;automation?:{id:string;updatedAt:number};
}
interface ResourcePort {
 trusted:boolean;
 epoch(selection:ResourceSelection):string|undefined;
 read(selection:ResourceSelection):Promise<ResourceProof|undefined>;
 manual?(op:"run"|"lookup",key:string,task:{id:string;updatedAt:number}):Promise<ManualActionReply>;
}
type Offer={selection:ResourceSelection;epoch:string;version:string;until:number;label:string;automation?:ResourceProof["automation"]};
/** Each authenticated page owns at most 32 locators. Neither snapshots nor prompts are retained. */
export class ResourceOffers {
 private readonly pages=new WeakMap<object,Map<string,Offer>>();
 private readonly inflight=new WeakMap<object,number>();
 constructor(private readonly now=Date.now){}
 async request(page:object,intent:ResourceIntent,port:ResourcePort):Promise<ResourceReply>{
  const count=this.inflight.get(page)??0;if(count>=3)return {kind:"unavailable"};
  this.inflight.set(page,count+1);
  try{return await this.perform(page,intent,port);}catch{return {kind:"unavailable"};}
  finally{this.inflight.set(page,(this.inflight.get(page)??1)-1);}
 }
 private async perform(page:object,intent:ResourceIntent,port:ResourcePort):Promise<ResourceReply>{
  let map=this.pages.get(page);if(!map){map=new Map();this.pages.set(page,map);}
  for(const [id,o] of map)if(o.until<=this.now())map.delete(id);
  if(intent.op==="issue"){
   const epoch=port.epoch(intent.selection);if(!epoch)return {kind:"denied"};
   const evidence=await port.read(intent.selection);
   if(!evidence||port.epoch(intent.selection)!==epoch)return {kind:"stale"};
   const resourceRef=randomUUID();
   if(map.size>=32)map.delete(map.keys().next().value!);
   const {version,label,automation}=evidence;
   map.set(resourceRef,{selection:intent.selection,epoch,version,label,automation,until:this.now()+300_000});
   return {kind:"reference",resourceRef};
  }
  const {use}=intent,o=map.get(use.resourceRef);
  const current=()=>!!o&&map!.get(use.resourceRef)===o&&o.until>this.now()&&port.epoch(o.selection)===o.epoch;
  if(!o||!current())return {kind:"stale"};
  if(intent.op==="confirm"&&!port.trusted)return {kind:"denied"};
  if(o.selection.kind!=="file"&&(use.startLine!==undefined||use.endLine!==undefined))return {kind:"denied"};
  if(Boolean(o.automation)!==Boolean(use.actionKey))return {kind:"denied"};
  if(intent.op==="preview")return {kind:"preview",label:o.label,action:o.automation?"run":"navigate"};
  if(o.automation&&port.manual&&use.actionKey){
   const receipt=await port.manual(intent.op==="lookup"?"lookup":"run",use.actionKey,o.automation);
   return current()?{kind:"receipt",receipt}:{kind:"stale"};
  }
  if(intent.op!=="confirm")return {kind:"denied"};
  const proof=await port.read(o.selection),d=proof?.destination;
  if(!proof||!d||proof.version!==o.version||!current())return {kind:"stale"};
  if(d.kind==="file"){
   const startLine=use.startLine??1,endLine=use.endLine??startLine;
   if(endLine>d.content.split(/\r\n|\r|\n/u).length)return {kind:"stale"};
   return {kind:"destination",destination:{...d,startLine,endLine}};
  }
  return {kind:"destination",destination:d};
 }
}
