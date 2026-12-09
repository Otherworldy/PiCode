import {createHash} from "node:crypto";
import {getPluginUiCapability} from "@picode/contracts";
import {readPluginNavigationFile,type NativePluginBinding} from "@picode/pi-host";
import {AUTOMATION_RUN,NAVIGATION_OPEN,zcodeNativePluginAutomationReadResultSchema,zcodeNativePluginHistoryResultSchema,zcodeNativePluginWorkspaceGitProjectionSchema,type ManualActionFrame,type ManualActionReply,type ResourceIntent,type ResourceSelection} from "@picode/shared";
import type {NativePluginGuiRunnerPorts} from "./native-plugin-gui-runners.js";
import type {NativePluginRuntimeAuthority} from "./native-plugin-runtime-authority.js";
import type {PageInstance} from "./native-plugin-page-types.js";
import {ResourceOffers,type ResourceProof} from "./native-plugin-resource-offers.js";
import {installedOwnerKey} from "./native-plugin-installed-owner.js";
export interface PageResourcePorts extends Pick<NativePluginGuiRunnerPorts,"readSessionHistory"|"readWorkspaceAutomations"|"readWorkspaceGit"|"inspectDomainRoutes"> {
 manual?(input:ManualActionFrame):Promise<ManualActionReply>;
}
const ids={file:"workspace.files.read",diff:"workspace.git.read",session:"session.read",message:"session.read",automation:"workspace.automations.read"} as const;
const hash=(...parts:unknown[])=>createHash("sha256").update(JSON.stringify(parts)).digest("hex");
export function resourceEvidence(runtime:NativePluginRuntimeAuthority,page:PageInstance,ports:PageResourcePorts|undefined,supported:(id:string)=>boolean){
 const c=runtime.readBoundUiContribution(page.binding);
 if(!c||c.id!==page.contributionId)return;
 const allowed=(kind:ResourceSelection["kind"])=>c.capabilities.includes(ids[kind])&&supported(ids[kind])&&(
  kind==="file"||(kind==="diff"?ports?.readWorkspaceGit&&page.domainRoutes?.head:
  kind==="automation"?ports?.manual&&ports.readWorkspaceAutomations&&page.domainRoutes?.automation:
  ports?.readSessionHistory&&page.session?.leaseId));
 const granted=(kind:ResourceSelection["kind"])=>{
   const d=runtime.read({pluginId:page.pluginId,workspaceKey:page.workspaceKey,attachmentWorkspaceKey:page.workspaceKey,target:{family:"capability",id:ids[kind],version:1}});
   return !!d?.granted&&d.assemblyId===page.binding.assemblyId&&d.installIdentity===page.binding.installIdentity&&d.viewId===page.binding.viewId&&d.installDigest===page.binding.installDigest;
 };
 return {c,allowed,granted};
}
export class PageResourceRequests {
 private readonly offers=new ResourceOffers();
 async request(runtime:NativePluginRuntimeAuthority,page:PageInstance,ports:PageResourcePorts,intent:ResourceIntent,live:()=>boolean,supported:(id:string)=>boolean,trusted:boolean){
  const evidence=resourceEvidence(runtime,page,ports,supported);
  if(!evidence)return {kind:"denied"} as const;
  const epoch=(s:ResourceSelection)=>{
   if(!live()||!evidence.allowed(s.kind))return;
   const cap=s.kind==="automation"?AUTOMATION_RUN:NAVIGATION_OPEN;
   if(!supported(cap)||!evidence.c.capabilities.includes(cap))return;
   const epochs=[];
   for(const id of [ids[s.kind],cap]){
    const d=runtime.read({pluginId:page.pluginId,workspaceKey:page.workspaceKey,attachmentWorkspaceKey:page.workspaceKey,target:{family:"capability",id,version:1}});
    if(!d?.granted||d.assemblyId!==page.binding.assemblyId||d.viewId!==page.binding.viewId||d.installDigest!==page.binding.installDigest)return;
    epochs.push(d.epoch);
   }
   return JSON.stringify(epochs);
  };
  const read=async(s:ResourceSelection):Promise<ResourceProof|undefined>=>{
   const id=ids[s.kind],session=getPluginUiCapability(id)?.scope==="session";
   const b=runtime.issueBinding({attachmentId:page.attachmentId,contributionId:page.contributionId,pluginId:page.pluginId,target:{family:"capability",id,version:1},
     scope:session?{kind:"session",workspaceKey:page.workspaceKey,sessionId:page.session!.id}:{kind:"workspace",workspaceKey:page.workspaceKey}});
   try{
    runtime.authority.verifyBinding(b);
    const proof=await this.readBound(page,ports,s,b,evidence.c.capabilityConstraints?.[id]?.pathPrefixes);
    runtime.authority.verifyBinding(b);return proof;
   }finally{runtime.authority.releaseBinding(b.bindingId);}
  };
  return this.offers.request(page,intent,{trusted,epoch,read,manual:(op,key,task)=>ports.manual!({op,key,owner:installedOwnerKey({...page.binding,workspaceKey:page.workspaceKey}),workspace:page.workspace,automationId:task.id,expectedUpdatedAt:task.updatedAt})});
 }
 private async readBound(p:PageInstance,ports:PageResourcePorts,s:ResourceSelection,b:NativePluginBinding,prefixes?:readonly string[]):Promise<ResourceProof|undefined>{
  const sig=AbortSignal.timeout(5000);
  if(s.kind==="file"){
   const file=await readPluginNavigationFile(p.workspace,s.path,prefixes);
   if(file)return {version:file.version,label:s.path,destination:{kind:"file",title:s.path,content:file.content,startLine:1,endLine:1}};
  }else if(s.kind==="diff"){
   const read=async(input:unknown)=>zcodeNativePluginWorkspaceGitProjectionSchema.parse(await ports.readWorkspaceGit!(p.workspace,input,sig));
   const h=await read({view:"head"});if(h.view!=="head"||h.state==="unavailable")return;
   const d=await read({view:"diff",path:s.path,staged:s.staged});
   if(d.view!=="diff"||d.diff.path!==s.path||d.diff.staged!==s.staged||d.diff.availability!=="patch"||!d.diff.patch||hash(await read({view:"head"}))!==hash(h))return;
   return {version:hash(h,d),label:s.path,destination:{kind:"diff",title:s.path,patch:d.diff.patch}};
  }else if(s.kind==="automation"){
   const r=zcodeNativePluginAutomationReadResultSchema.parse(await ports.readWorkspaceAutomations!(p.workspace,{view:"list"},sig));
   if(r.status!=="available"||r.view.kind!=="list")return;
   const task=r.view.items.find(t=>t.automationId===s.automationId);
   if(task)return {version:hash(task),label:task.title||task.automationId,automation:{id:task.automationId,updatedAt:task.updatedAt}};
  }else{
   let cursor:string|undefined;
   const sessionId=p.session!.id;
   for(let n=0;n<4;n++){
    const r=zcodeNativePluginHistoryResultSchema.parse(await ports.readSessionHistory!(b,s.kind==="session"?{kind:"overview"}:{kind:"page",limit:32,cursor},sig));
    if(r.kind==="overview"&&s.kind==="session"&&r.overview.sessionId===sessionId)return {version:hash(p.session,r.overview.branch),label:r.overview.title||sessionId,destination:{kind:"session",sessionId}};
    if(r.kind!=="page"||r.page.sessionId!==sessionId||s.kind!=="message")return;
    const m=s.messageId?r.page.entries.find(e=>e.messageId===s.messageId):r.page.entries[0];
    if(m){const query=m.text.trim().slice(0,100);if(!query)return;
     return {version:hash(p.session,r.page.branch,m),label:query,destination:{kind:"message",sessionId,messageId:m.messageId,query}};
    }
    if(!r.page.nextCursor)return;cursor=r.page.nextCursor;
   }
  }
 }
}
