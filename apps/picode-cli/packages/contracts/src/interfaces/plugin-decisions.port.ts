import type {PluginDecisionAnswer,PluginDecisionReply} from "@picode/shared";
export interface PluginDecisionStorePort {
 request(owner:string,input:unknown,authorize:()=>void):Promise<PluginDecisionReply>;
 answer(owner:string,input:PluginDecisionAnswer,authorize:()=>void):Promise<PluginDecisionReply>;
}
