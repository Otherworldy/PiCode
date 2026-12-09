import {randomUUID} from "node:crypto";
import type {PluginDecisionStorePort} from "@picode/contracts";
import {DECISION_READ,DECISION_WRITE,type PageDecisionIntent,type PageDecisionResult,type PluginDecisionItem} from "@picode/shared";
import type {NativePluginRuntimeAuthority} from "./native-plugin-runtime-authority.js";
import type {PageInstance} from "./native-plugin-page-types.js";
import {installedOwnerKey} from "./native-plugin-installed-owner.js";

const MAX_OFFERS=256, OFFER_TTL_MS=5*60_000;
export const decisionUnavailable:PageDecisionResult={status:"decisionReview",reply:{kind:"unavailable"}};
type Offer={page:PageInstance; until:number; epochs:string; items:PluginDecisionItem[]};

/** The authenticated client renders these offers outside the plugin frame. Nothing in the runner can answer. */
export class PageDecisionOffers {
  private readonly offers=new Map<string,Offer>();
  drop(page:PageInstance){for(const [id,o] of this.offers)if(o.page===page)this.offers.delete(id);}
  async request(store:PluginDecisionStorePort|undefined,runtime:NativePluginRuntimeAuthority,page:PageInstance,intent:PageDecisionIntent,live:()=>boolean,supported:(id:string)=>boolean):Promise<PageDecisionResult>{
    if(!store)return decisionUnavailable;
    const authority=()=>{
      if(!live())return;
      const c=runtime.readBoundUiContribution(page.binding);
      if(!c||c.id!==page.contributionId||c.scope!=="workspace"||!c.runner)return;
      const epochs=[];
      for(const id of [DECISION_READ,DECISION_WRITE]){
        if(!supported(id)||!c.capabilities.includes(id))return;
        const d=runtime.read({pluginId:page.pluginId,workspaceKey:page.workspaceKey,attachmentWorkspaceKey:page.workspaceKey,target:{family:"capability",version:1,id}});
        if(!d?.granted||d.viewId!==page.binding.viewId||d.installIdentity!==page.binding.installIdentity||d.installDigest!==page.binding.installDigest||d.assemblyId!==page.binding.assemblyId)return;
        epochs.push(d.epoch);
      }
      return JSON.stringify(epochs);
    };
    const epochs=authority();if(!epochs)return decisionUnavailable;
    const verify=()=>{if(authority()!==epochs)throw new Error("stale_decision_binding");};
    const key=installedOwnerKey({...page.binding,workspaceKey:page.workspaceKey});
    for(const [id,o] of this.offers)if(o.until<=Date.now())this.offers.delete(id);
    if(intent.op==="present"){
      const reply=await store.request(key,{version:1,op:"list",after:intent.after},verify);verify();
      if(reply.kind!=="pending"||!reply.items.length)return {status:"decisionReview",reply};
      const offerId=randomUUID();
      if(this.offers.size>=MAX_OFFERS)this.offers.delete(this.offers.keys().next().value!);
      this.offers.set(offerId,{page,epochs,until:Date.now()+OFFER_TTL_MS,items:reply.items});
      return {status:"decisionReview",reply,offerId};
    }
    const {offerId,op:_,...answer}=intent;
    const o=this.offers.get(offerId);
    if(!o||o.page!==page||o.epochs!==epochs||!o.items.some(i=>i.decisionRef===answer.decisionRef&&i.contentVersion===answer.contentVersion&&i.options.some(x=>x.id===answer.optionId)))return decisionUnavailable;
    const reply=await store.answer(key,answer,verify);verify();
    return {status:"decisionReview",reply};
  }
}
