import {useEffect,useState} from "react";
import {uuidv7,type ZCodeNativePluginGuiResult} from "@picode/shared";
import {useConfirmDialog} from "@/hooks/useConfirmDialog.js";
import {useOptionalServices} from "@/hooks/useServices.js";
import {useZCodeIntl} from "@/i18n/IntlProvider.js";
import type {PluginGuiContribution,PluginGuiHostWorkspace} from "../contract.js";
type Entry=Extract<ZCodeNativePluginGuiResult,{status:"sessionHandoffs"}>["entries"][number];
/** An untrusted page does not get this operation. Host-owned confirmation freezes both identities. */
export function useSessionHandoff(ws:PluginGuiHostWorkspace|null,id:string|undefined,entries:readonly PluginGuiContribution[]){
 const service=useOptionalServices()?.nativePluginGuiService,confirm=useConfirmDialog(),{intl}=useZCodeIntl();
 const fingerprint=JSON.stringify(entries.map(e=>[e.pluginId,e.contributionId,e.viewId]));
 const scope=JSON.stringify([ws?.workspacePath,ws?.workspaceIdentity,ws?.remoteSessionId,id,fingerprint]);
 const [available,setAvailable]=useState<{scope:string;rows:Entry[]}|null>(null);
 useEffect(()=>{
  if(!service||!ws||!id||!entries.length)return;
  let open=true;
  void service.request({kind:"inspectSessionHandoffs",workspace:ws,sessionId:id}).then(res=>{if(open&&res.status==="sessionHandoffs")setAvailable({scope,rows:res.entries});}).catch(()=>{});
  return ()=>{open=false;};
 },[scope,ws,id,service,entries.length]);
 return (e:PluginGuiContribution):Promise<unknown>|undefined=>{
  const target=available?.scope===scope&&available.rows.find(x=>x.viewId===e.viewId&&x.contributionId===e.contributionId&&x.pluginId===e.pluginId&&x.method===e.actionIds[0]);
  if(!target||!service||!ws||!id)return;
  return confirm({title:intl.formatMessage({id:"plugin.execution.handoff.title"}),description:intl.formatMessage({id:"plugin.execution.handoff.detail"},{plugin:target.pluginId,session:id}),testId:"native-plugin-session-handoff"}).then(ok=>ok?service.request({kind:"handoffSession",workspace:ws,sessionId:id,...target,commandId:uuidv7()}):undefined);
 };
}
