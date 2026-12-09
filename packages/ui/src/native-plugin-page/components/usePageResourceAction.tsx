import {useCallback,useEffect,useMemo,useRef,useState} from "react";
import type {ResourceIntent,ResourceReply,ResourceUse} from "@picode/shared";
import {useServices} from "@/hooks/useServices.js";
import {useZCodeIntl} from "@/i18n/IntlProvider.js";
import type {PageResourceAction} from "../domain/guiBridgeResources.js";
import {usePageResourceNavigator} from "./ResourceNavigationContext.js";

type Presentation={use:ResourceUse;label:string;action:"run"|"navigate";finish:(reply:Record<string,unknown>)=>void;busy:boolean};
export function usePageResourceAction(instanceId:string|undefined,workspacePath:string,workspaceIdentity?:string){
  const {nativePluginPageService:service}=useServices();
  const navigate=usePageResourceNavigator();
  const {intl}=useZCodeIntl();
  const workspace=useMemo(()=>({workspacePath,...(workspaceIdentity?{workspaceIdentity}:{})}),[workspacePath,workspaceIdentity]);
  const scope=workspaceIdentity?.trim()||workspacePath;
  const [shown,setShown]=useState<Presentation|null>(null);
  const pending=useRef<Presentation|null>(null);
  const lifetime=useMemo(()=>({active:true,busy:false}),[instanceId,workspace,service]);
  useEffect(()=>{lifetime.active=true;return ()=>{lifetime.active=false;pending.current?.finish({kind:"stale"});pending.current=null;};},[lifetime]);
  const control=useCallback(async(intent:ResourceIntent):Promise<ResourceReply>=>{
    if(!instanceId||!lifetime.active||!service)return {kind:"unavailable"};
    const r=await service.control({kind:"pageResource",instanceId,workspace,intent}).catch(()=>undefined);
    return lifetime.active&&r?.status==="pageResource"?r.reply:{kind:"stale"};
  },[instanceId,lifetime,service,workspace]);
  const act=useCallback<PageResourceAction>(async intent=>{
    if(intent.op==="issue"){const r=await control(intent);return r.kind==="reference"?{kind:r.kind,resourceRef:r.resourceRef}:{kind:r.kind};}
    if(intent.op==="lookup"){const r=await control({op:"lookup",use:intent.use});return r.kind==="receipt"?{kind:r.kind,receipt:r.receipt}:{kind:r.kind};}
    if(lifetime.busy||pending.current)return {kind:"unavailable"};
    lifetime.busy=true;
    try{
      const r=await control({op:"preview",use:intent.use});
      if(r.kind!=="preview")return {kind:r.kind};
      if(!lifetime.active|| (r.action==="navigate"&&!navigate))return {kind:"unavailable"};
      return await new Promise<Record<string,unknown>>(finish=>{
        const p={use:intent.use,label:r.label,action:r.action,busy:false,finish};
        pending.current=p;setShown(p);
      });
    }finally{lifetime.busy=false;}
  },[control,lifetime,navigate]);
  const finish=(p:Presentation,reply:Record<string,unknown>)=>{if(pending.current!==p)return;pending.current=null;setShown(null);p.finish(reply);};
  const confirm=async(p:Presentation)=>{
    if(pending.current!==p||!lifetime.active||p.busy)return;
    p.busy=true;
    const r=await control({op:"confirm",use:p.use});
    if(!lifetime.active||pending.current!==p)return;
    if(r.kind==="destination")finish(p,{kind:navigate?.(scope,r.destination)?"located":"unavailable"});
    else if(r.kind==="receipt")finish(p,{kind:"receipt",receipt:r.receipt});
    else finish(p,{kind:r.kind});
  };
  const controlUi=shown&&shown===pending.current?<div role="group" className="flex shrink-0 items-center gap-2 border-b border-border p-2 text-ui-sm" data-testid="plugin-resource-confirm">
    <span className="min-w-0 flex-1 truncate">{shown.label}</span>
    <button type="button" data-testid="resource-accept" onClick={e=>{if(e.nativeEvent.isTrusted)void confirm(shown);}}>{intl.formatMessage({id:shown.action==="run"?"pluginUi.resource.run":"pluginUi.resource.open"})}</button>
    <button type="button" onClick={e=>{if(e.nativeEvent.isTrusted&&!shown.busy)finish(shown,{kind:"denied"});}}>{intl.formatMessage({id:"pluginUi.resource.cancel"})}</button>
  </div>:null;
  return {act,controlUi,canNavigate:!!navigate};
}
