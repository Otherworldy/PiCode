import type {ZCodeNativePluginGuiResult,ZCodeNativePluginGuiTarget} from "@picode/shared";
import type {PluginGuiHostWorkspace} from "../contract.js";
/** A read-only directory negotiation. Legacy strict peers never see new response fields. */
export async function readPluginDirectory(service:{request(q:ZCodeNativePluginGuiTarget):Promise<ZCodeNativePluginGuiResult>},workspace:PluginGuiHostWorkspace,sessionId?:string){
 const target={workspace,...(sessionId?{sessionId}:{})};
 const modern=await service.request({...target,kind:"listPublicContributions"}).catch(()=>undefined);
 return modern?.status==="contributions"?modern:service.request({...target,kind:"listContributions"});
}
