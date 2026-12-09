import {pluginFileChangesInput,type PrefixChangesFrame,type PrefixChangesReply} from "@picode/shared";
import {normalizeScopedRelativePath,type NativePluginBinding} from "@picode/pi-host";

type Scope=PrefixChangesFrame["workspace"]&{remoteSessionId?:string};
const within=(p:string,scope:string)=>p===scope||p.startsWith(scope+"/");
export function createBoundFileChanges(input:{binding:NativePluginBinding;workspace:Scope;prefixes?:readonly string[];verify():unknown;request(f:PrefixChangesFrame,s:AbortSignal):Promise<PrefixChangesReply>}){
 const {binding,workspace,verify}=input;
 const prefixes=input.prefixes;
 if(workspace.remoteSessionId||binding.scope.kind!=="workspace"||binding.scope.workspaceKey!==(workspace.workspaceIdentity?.trim()||workspace.workspacePath)||!prefixes?.length||prefixes.length>8)return;
 let target:string[]|undefined,disposed=false,pending:Promise<PrefixChangesReply>|undefined;
 const available=()=>{try{verify();return !disposed;}catch{return false;}};
 const send=(op:PrefixChangesFrame["op"],p:string[],signal:AbortSignal,cursor?:PrefixChangesFrame["cursor"])=>input.request({op,prefixes:p,lease:binding.bindingId,workspace:{workspacePath:workspace.workspacePath,...(workspace.workspaceIdentity?{workspaceIdentity:workspace.workspaceIdentity}:{})},cursor},signal);
 const release=async()=>{const p=target;target=undefined;if(p)await send("release",p,AbortSignal.timeout(5000)).catch(()=>{});};
 return {
  available,
  async read(raw:unknown,signal:AbortSignal):Promise<PrefixChangesReply>{
   signal.throwIfAborted();const q=pluginFileChangesInput.safeParse(raw);
   if(!q.success||!available()||pending)return {kind:"unavailable"};
   if(q.data.close){await release();return {kind:"closed"};}
   const asked=q.data.prefixes?.map(p=>normalizeScopedRelativePath(p))??target??prefixes;
   const selected=[...new Set(asked.flatMap(p=>prefixes.flatMap(a=>within(p,a)?[p]:within(a,p)?[a]:[])))].sort();
   if(!selected.length||selected.length>8||(target&&JSON.stringify(target)!==JSON.stringify(selected)))return {kind:"unavailable"};
   target=selected;
   try{
     pending=send("read",selected,signal,q.data.cursor);
     const result=await pending;
     if(!available()||signal.aborted){await release();return {kind:"unavailable"};}
     if(result.kind==="batch"&&!result.changes.every(c=>selected.some(p=>within(normalizeScopedRelativePath(c.path),p)))){await release();return {kind:"unavailable"};}
     return result;
   }finally{pending=undefined;}
  },
  async close(){disposed=true;await pending?.catch(()=>{});await release();}
 };
}
