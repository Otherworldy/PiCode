import type {HandoffOffers} from "./native-plugin-handoff-offers.js";
import { getPluginUiCapability,isPluginUiContribution } from "@picode/contracts";
import type { PluginGuiHub } from "@picode/pi-host";
import type { ZCodeNativePluginGuiResult,ZCodeNativePluginGuiTarget } from "@picode/shared";
import { ensureGuiWorkspaceRunner,type GuiRunnerHandles,type NativePluginGuiRunnerPorts } from "./native-plugin-gui-runners.js";
import type { NativePluginRuntimeAuthority } from "./native-plugin-runtime-authority.js";
type Operation=Extract<ZCodeNativePluginGuiTarget,{kind:"inspectSessionHandoffs"|"handoffSession"}>;
export async function sessionMenuHandoff(op:Operation,h:{offers:HandoffOffers;runtime:NativePluginRuntimeAuthority;runners:GuiRunnerHandles;runnerPorts?:NativePluginGuiRunnerPorts;hub:PluginGuiHub;workspaceKey:string;attachmentId:string;current:()=>boolean}):Promise<ZCodeNativePluginGuiResult>{
 const {runtime,workspaceKey,attachmentId}=h;
 const cap="session.execution.bind";
 const found=()=>{
  if(!getPluginUiCapability(cap)?.supported||!h.runnerPorts?.executions||!h.current())return [];
  return runtime.listAssembledContributions(workspaceKey).flatMap(g=>g.contributions.flatMap(c=>{
   if(!isPluginUiContribution(c)||c.scope!=="workspace"||c.slot!=="session.menu"||!c.runner||c.targetSurfaceId)return [];
   const action=c.actions[0];if(!action?.requires.includes(cap)||h.hub.hasCallHandler(g.pluginId,action.id,workspaceKey,op.sessionId))return [];
   const descriptor=()=>runtime.read({pluginId:g.pluginId,target:{family:"capability",id:cap,version:1},workspaceKey,attachmentWorkspaceKey:workspaceKey});
   const granted=descriptor();
   if(!granted?.granted||granted.viewId!==g.viewId)return [];
   const leaseScope={kind:"session" as const,workspaceKey,sessionId:op.sessionId};
   const lease=runtime.authority.readLease(leaseScope);
   const valid=()=>{const now=descriptor();return h.current()&&now?.granted===true&&now.viewId===g.viewId&&now.assemblyId===granted.assemblyId&&now.epoch===granted.epoch&&runtime.authority.readLease(leaseScope)===lease;};
   return [{g,c,method:action.id,valid}];
  }));
 };
 const offerKey=(pluginId:string,cid:string,viewId:string,method:string)=>[attachmentId,workspaceKey,op.sessionId,pluginId,cid,viewId,method];
 if(op.kind==="inspectSessionHandoffs")return {status:"sessionHandoffs",entries:found().slice(0,256).map(({g,c,method,valid})=>({pluginId:g.pluginId,viewId:g.viewId,contributionId:c.id,method,offerId:h.offers.issue(offerKey(g.pluginId,c.id,g.viewId,method),valid)}))};
 const reject=(code:string)=>({status:"called",commandId:op.commandId,outcome:"rejected",code,message:"Session handoff unavailable"} as const);
 if((op.workspace.workspaceIdentity?.trim()||op.workspace.workspacePath)!==workspaceKey||op.workspace.remoteSessionId)return reject("stale_binding");
 if(!h.offers.take(op.offerId,offerKey(op.pluginId,op.contributionId,op.viewId,op.method)))return reject("stale_binding");
 const hit=found().find(({g,c,method})=>g.pluginId===op.pluginId&&g.viewId===op.viewId&&c.id===op.contributionId&&method===op.method);
 if(!hit)return reject("unsupported_route");
 const scope={kind:"session" as const,workspaceKey,sessionId:op.sessionId};
 const lease=runtime.authority.readLease(scope);
 const assembly=runtime.assemblyId(op.pluginId,workspaceKey);
 const check=()=>h.current()&&runtime.assemblyId(op.pluginId,workspaceKey)===assembly&&runtime.authority.readLease(scope)===lease;
 const gen=runtime.generationSnapshot(op.pluginId,workspaceKey);
 if(!gen||gen.viewId!==op.viewId||!assembly)return reject("stale_binding");
 const runner=await ensureGuiWorkspaceRunner({runtime,runners:h.runners,runnerPorts:h.runnerPorts,attachmentId,workspace:op.workspace,workspaceKey,pluginId:op.pluginId,contribution:hit.c,viewId:gen.viewId,copyId:gen.copyId});
 const binding=runner?.bindings.find(b=>b.target.family==="capability"&&b.target.id===cap);
 if(!binding||!runner||!check())return reject("not_granted");
 const selectedSession=()=>{runtime.authority.verifyBinding(binding);return check()?op.sessionId:undefined;};
 try{
  const data=await runner.runner.call({action:op.method,commandId:op.commandId,input:{params:{attemptKey:op.commandId}},selectedSession});
  if(!selectedSession())return reject("stale_binding");
  return {status:"called",commandId:op.commandId,outcome:"ok",...(data===undefined?{}:{data:data as never})};
 }catch{return reject("stale_binding");}
}
