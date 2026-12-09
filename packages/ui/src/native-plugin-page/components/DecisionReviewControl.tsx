import {useLayoutEffect,useRef,useState} from "react";
import type {PageDecisionIntent,PageDecisionResult} from "@picode/shared";
import {Button} from "@/components/ui/button.js";
import {useServices} from "@/hooks/useServices.js";
import {useZCodeIntl} from "@/i18n/IntlProvider.js";

/** Trusted chrome. A plugin can propose a choice, never press these buttons. */
export function DecisionReviewControl({instanceId,workspacePath,workspaceIdentity}:{instanceId:string;workspacePath:string;workspaceIdentity?:string}){
  const service=useServices().nativePluginPageService;
  const {intl}=useZCodeIntl();
  const current=useRef(0);
  const [view,setView]=useState<PageDecisionResult>();
  const [busy,setBusy]=useState(false);
  useLayoutEffect(()=>()=>{current.current++;},[instanceId,service,workspaceIdentity,workspacePath]);
  async function request(intent:PageDecisionIntent){
    const generation=++current.current;setBusy(true);
    const r=await service?.control({kind:"decisionReview",workspace:{workspacePath,workspaceIdentity},instanceId,intent}).catch(()=>undefined);
    if(generation!==current.current)return;
    setBusy(false);setView(r?.status==="decisionReview"?r:{status:"decisionReview",reply:{kind:"unavailable"}});
  }
  const reply=view?.reply,offerId=view?.offerId;
  return (<section className="max-h-64 shrink-0 overflow-auto border-b border-border p-2 text-ui-sm" data-testid="plugin-decision-control">
    <Button variant="outline" type="button" size="sm" disabled={!service||busy} data-testid="decision-refresh" onClick={()=>void request({op:"present"})}>{intl.formatMessage({id:"plugin.decision.review"})}</Button>
    {reply?.kind==="pending"&&<><ul>{reply.items.map(item=><li key={item.decisionRef} className="my-2 space-y-1"><strong><bdi>{item.businessKey} · {item.contentVersion}</bdi></strong><p className="whitespace-pre-wrap [overflow-wrap:anywhere]"><bdi>{item.summary}</bdi></p>
      {item.options.map(o=><Button key={o.id} disabled={!offerId||busy} size="sm" type="button" variant="outline" onClick={ev=>{if(offerId&&ev.nativeEvent.isTrusted)void request({op:"answer",offerId,decisionRef:item.decisionRef,contentVersion:item.contentVersion,optionId:o.id});}}>{o.label}</Button>)}</li>)}</ul>
      {!reply.items.length&&intl.formatMessage({id:"plugin.decision.empty"})}
      {reply.next&&<Button variant="ghost" disabled={busy} size="sm" onClick={()=>void request({op:"present",after:reply.next})}>{intl.formatMessage({id:"plugin.decision.more"})}</Button>}
    </>}
    {reply&&reply.kind!=="pending"&&<p aria-live="polite" data-testid="decision-outcome" data-state={"item" in reply?reply.item.state:"unavailable"} data-receipt={"item" in reply?reply.item.receiptId:undefined}>
      {intl.formatMessage({id:"item" in reply?({answered:"plugin.decision.answered",superseded:"plugin.decision.superseded",withdrawn:"plugin.decision.withdrawn",pending:"plugin.decision.review"} as const)[reply.item.state]:"plugin.decision.unavailable"})} {"item" in reply&&reply.item.options.find(o=>o.id===reply.item.selected)?.label}
    </p>}
  </section>);
}
