import type { Model, Api } from "@earendil-works/pi-ai";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { NativePluginToolBinding } from "@picode/contracts";
import { getPiSdkStatus } from "./pi-sdk.js";
import { invokeInteractionTool } from "./native-plugin-tool-process.js";
import type { PiCapabilityPorts } from "./host-capabilities.js";
import type { CreatePiSessionInput } from "./types.js";
import type { ToolInteractionReceipt } from "./tool-interaction-calls.js";

/** Allow only the specific verified bundled encoder, never infer this from a vendor's model ID. */
export function orderedInteractionRoute(model:Model<Api>|undefined,runtime:ModelRuntime):boolean{
  const sdk=getPiSdkStatus();
  return sdk.active==="builtin" && sdk.builtinVersion==="1.7.0" && model?.provider==="anthropic" &&
    model.api==="anthropic-messages" && model.input.includes("image") &&
    !runtime.getRegisteredProviderConfig(model.provider) && !runtime.getRegisteredNativeProvider(model.provider);
}
export async function runDedicatedInteraction(input:{
 binding:Extract<NativePluginToolBinding,{kind:"toolInteraction"}>;args:unknown;callId:string;signal?:AbortSignal;
 bind:CreatePiSessionInput["bindToolInteraction"];ports?:PiCapabilityPorts;modelReady():boolean;record(receipt:ToolInteractionReceipt):Promise<void>;
}){
 const {binding:b,ports}=input;
 const current=()=>ports?.verifyNativePluginTool?.(b)===true;
 if(input.signal?.aborted||!current()||!await ports?.verifyNativePluginToolInstall?.(b)||input.signal?.aborted||!current())throw new Error("plugin_capability_revoked");
 const revoked=new AbortController(), signal=input.signal?AbortSignal.any([input.signal,revoked.signal]):revoked.signal;
 const call=input.bind?.({toolName:b.tool.name,toolCallId:input.callId,pluginId:b.pluginId,surfaceId:b.surfaceId,generation:b.generation,signal,
  authorize:()=>current()?"available":"not_granted",allowsImages:()=>ports?.verifyNativeInteractionImages?.(b)===true && input.modelReady(),record:input.record});
 if(!call?.finish)throw new Error("missing_target");
 const check=setInterval(()=>{if(!current())revoked.abort(new Error("plugin_capability_revoked"));},1000);check.unref();
 try{
   const result=await invokeInteractionTool({rootPath:b.rootPath,entryPath:b.entryPath,args:input.args,signal:call.signal??signal,request:d=>call.handle.request(d)});
   if(!current())throw new Error("plugin_capability_revoked");
   return {content:await call.finish(result),details:{}};
 }finally{clearInterval(check);call.close();}
}
