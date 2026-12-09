import assert from "node:assert/strict";
import test from "node:test";
import {DECISION_READ,DECISION_WRITE,type PluginDecisionItem} from "@picode/shared";
import type {PluginDecisionStorePort} from "@picode/contracts";
import {PageDecisionOffers,decisionUnavailable} from "./native-plugin-page-decisions.js";
import type {PageInstance} from "./native-plugin-page-types.js";
import type {NativePluginRuntimeAuthority} from "./native-plugin-runtime-authority.js";

test("only the displayed choices on the authenticated, current page can settle; no runner permission is minted",async()=>{
  const ctrl=new PageDecisionOffers();let epoch=1,live=true,answers=0,granted=true;
  const binding={viewId:"v",assemblyId:"a",installIdentity:"i",installDigest:"d",pluginId:"review"};
  const page={binding,pluginId:"review",contributionId:"panel",workspaceKey:"w"} as PageInstance;
  const runtime={readBoundUiContribution:()=>({id:"panel",runner:"p",scope:"workspace",capabilities:[DECISION_WRITE,DECISION_READ]}),read:()=>({...binding,granted,epoch})} as unknown as NativePluginRuntimeAuthority;
  const item:PluginDecisionItem={state:"pending",decisionRef:"pd_00000000-0000-4000-8000-000000000000",businessKey:"r",contentVersion:"v3",summary:"Preview",options:[{id:"yes",label:"Yes"},{id:"no",label:"No"}]};
  const store:PluginDecisionStorePort={request:async(_owner,_q,verify)=>{verify();return {kind:"pending",items:[item]};},answer:async(_owner,_q,verify)=>{verify();answers++;return {kind:"decision",item};}};
  const run=(p:PageInstance,i:Parameters<PageDecisionOffers["request"]>[3])=>ctrl.request(store,runtime,p,i,()=>live,()=>true);
  const {offerId}=await run(page,{op:"present"});assert.ok(offerId);
  const input={op:"answer" as const,offerId,decisionRef:item.decisionRef,contentVersion:"v3",optionId:"yes"};
  for(const alt of [{optionId:"other"},{decisionRef:"other"},{contentVersion:"v4"}])assert.deepEqual(await run(page,{...input,...alt}),decisionUnavailable);
  assert.deepEqual(await run({...page},input),decisionUnavailable);granted=false;assert.deepEqual(await run(page,input),decisionUnavailable);
  granted=true;epoch++;assert.deepEqual(await run(page,input),decisionUnavailable);assert.equal(answers,0);
  const fresh=await run(page,{op:"present"});assert.ok(fresh.offerId);
  const next={...input,offerId:fresh.offerId};live=false;assert.deepEqual(await run(page,next),decisionUnavailable);live=true;
  await run(page,next);assert.equal(answers,1);ctrl.drop(page);assert.deepEqual(await run(page,next),decisionUnavailable);
});
