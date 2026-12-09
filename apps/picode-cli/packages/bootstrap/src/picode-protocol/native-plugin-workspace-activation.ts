import {isPluginUiContribution,type Logger} from "@picode/contracts";
import {isRemoteWorkspaceIdentity} from "@picode/shared";
import {WorkspaceActivationBudget} from "./native-plugin-activation.js";
import {ensureGuiWorkspaceRunner,GuiRunnerHandles,type NativePluginGuiRunnerPorts} from "./native-plugin-gui-runners.js";
import type {NativePluginRuntimeAuthority} from "./native-plugin-runtime-authority.js";
type Workspace={workspacePath:string;workspaceIdentity?:string};

/** Only an authenticated desktop attachment can establish the opened workspace. A phone never creates an owner. */
export class WorkspacePluginActivation {
 private readonly open=new Map<string,{workspace:Workspace;attachment:string}>();
 private readonly budget=new WorkspaceActivationBudget();
 constructor(private readonly runtime:NativePluginRuntimeAuthority,private readonly ports:NativePluginGuiRunnerPorts,private readonly log?:Logger){
  runtime.onClose(e=>{
    if(e.kind==="dispose"){this.budget.dispose();this.open.clear();}
    else if(e.kind==="attachment"){
      for(const [w,o] of this.open)if(o.attachment===e.attachmentId)this.open.delete(w);
      this.budget.retire(a=>a.attachment===e.attachmentId);
    }else if(e.kind==="grantsRevoked")this.budget.retire(a=>a.plugin===e.pluginId);
    else if(e.kind==="pluginDisabled")this.budget.retire(a=>a.plugin===e.pluginId&&(!e.workspaceKey||a.workspace===e.workspaceKey),true);
  });
 }
 opened(workspace:Workspace,attachment:string){
  const key=workspace.workspaceIdentity?.trim()||workspace.workspacePath,att=this.runtime.authority.readAttachment(attachment);
  if(isRemoteWorkspaceIdentity(key)||att?.kind!=="desktop"||att.workspaceKey!==key)return;
  const previous=this.open.get(key);
  if(previous?.attachment===attachment&&previous.workspace.workspacePath===workspace.workspacePath)return;
  this.open.set(key,{workspace,attachment});void this.runtime.prepare({workspaceKey:key,workspacePath:workspace.workspacePath}).catch(()=>{});
 }
 ready({workspaceKey,workspacePath}:{workspaceKey:string;workspacePath:string}){
  const owner=this.open.get(workspaceKey);if(!owner||owner.workspace.workspacePath!==workspacePath)return;
  for(const g of this.runtime.listAssembledContributions(workspaceKey)){
    const entries=g.contributions.filter(isPluginUiContribution).filter(c=>c.activateOnWorkspace);
    if(entries.length!==1)continue;
    const contribution=entries[0]!,action=contribution.actions.find(a=>a.id===contribution.activateOnWorkspace);
    if(!action||contribution.scope!=="workspace"||action.gesture||action.execution==="job"||!contribution.runner)continue;
    const pluginId=g.pluginId,generation=this.runtime.assemblyId(pluginId,workspaceKey),snap=this.runtime.generationSnapshot(pluginId,workspaceKey);
    if(!generation||!snap||!action.requires.every(id=>this.runtime.read({pluginId,workspaceKey,attachmentWorkspaceKey:workspaceKey,target:{family:"capability",id,version:1}})?.granted))continue;
    this.budget.offer({workspace:workspaceKey,plugin:pluginId,generation,attachment:owner.attachment,run:async signal=>{
      signal.throwIfAborted();if(this.open.get(workspaceKey)!==owner||this.runtime.assemblyId(pluginId,workspaceKey)!==generation)return;
      const runners=new GuiRunnerHandles();
      const stop=()=>{runners.closed=true;};signal.addEventListener("abort",stop,{once:true});
      try{
        const h=await ensureGuiWorkspaceRunner({runners,runtime:this.runtime,runnerPorts:this.ports,attachmentId:owner.attachment,workspaceKey,workspace:owner.workspace,pluginId,contribution,viewId:snap.viewId,copyId:snap.copyId});
        signal.throwIfAborted();
        if(!h||!action.requires.every(id=>h.bindings.some(b=>b.target.family==="capability"&&b.target.id===id)))return;
        this.log?.info("native plugin workspace activation started",{pluginId,generation});
        await h.runner.call({action:action.id,commandId:"activation:"+generation,input:{reason:"workspaceReady",generation},signal,timeoutMs:10_000});
        signal.throwIfAborted();this.log?.info("native plugin workspace activation completed",{pluginId,generation});
      }finally{
        signal.removeEventListener("abort",stop);runners.closed=true;await Promise.allSettled([...runners.values()].map(h=>h.runner.dispose()));runners.clear();
      }
    }});
  }
 }
}
