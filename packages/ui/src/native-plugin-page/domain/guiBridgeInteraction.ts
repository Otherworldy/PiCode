import type {InteractionPageResponse} from "@picode/plugin-sdk/page";
import type {NativePluginPageGuiBridgeConfig} from "../contract.js";
import {dispatchPageApiQuery} from "./guiBridgeQuery.js";
import type {AnswerDraft} from "./toolAnswerDraft.js";

/** A registered answer page has no GUI runner subscription. Only its bound draft is addressable. */
export function dispatchInteractionFrame(data:Record<string,unknown>,config:NativePluginPageGuiBridgeConfig,post:(frame:Record<string,unknown>)=>void):boolean {
  const {interaction,surfaceId,queryApi}=config;
  const requestId=data.requestId;
  if(data.type==="guiInteraction"){
    if(typeof requestId==="string"&&requestId.length>0&&requestId.length<=128){
      const done=(result:InteractionPageResponse)=>post({type:"guiInteractionResult",requestId,result});
      if(!interaction)done({kind:"unavailable",code:"unsupported_route"});
      else void interaction(data.action).then(done,()=>done({kind:"unavailable",code:"invalid_request"}));
    }
    return true;
  }
  if(!interaction)return false;
  if(data.type==="guiSubscribe" && (data.surfaceId===undefined || data.surfaceId===surfaceId)){
    post({type:"guiState",surfaceId,stateRevision:0,state:null,streams:[],...(data.includePageFeatures===true?{pageFeatures:{interaction:true,jobs:false,apiQuery:!!queryApi}}:{})});
  }else if(data.type==="guiCall" && typeof requestId==="string" && requestId.length<=128){
    post({type:"guiCallResult",requestId,result:{status:"called",commandId:requestId,outcome:"rejected",code:"unsupported_route",message:"This is a tool answer page"}});
  }else dispatchPageApiQuery(data,queryApi,post);
  return true;
}

export async function answerPageAction(draft:AnswerDraft|undefined,raw:unknown,focusImage:(id:string)=>boolean,review:()=>Promise<boolean>):Promise<InteractionPageResponse>{
  if(!draft || !raw || typeof raw!=="object")return {kind:"unavailable",code:"missing_target"};
  const a=raw as Record<string,unknown>,keys=Object.keys(a).length;
  if(a.op==="read" && keys===1)return draft.snapshot();
  if(draft.frozen)return {kind:"unavailable",code:"frozen"};
  if(a.op==="draft"){draft.edit(a);return draft.snapshot();}
  if(a.op==="focusImage" && keys===2 && typeof a.fieldId==="string" && focusImage(a.fieldId))return {kind:"ok"};
  if(a.op==="review" && keys===1)return await review()?{kind:"ok"}:{kind:"unavailable",code:"review_failed"};
  return {kind:"unavailable",code:"unsupported_route"};
}
