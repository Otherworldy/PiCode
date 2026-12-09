import {createHash} from "node:crypto";
import type { PluginReceiptRecord } from "@picode/contracts";
import type { ConversationRow } from "@picode/shared/picode-protocol-v4";
import { commandClient,executionInputDigest,type ExecutionEvidence } from "./native-plugin-session-executions.js";
const OUTPUT_BYTES=16_384;
type Origin=Pick<PluginReceiptRecord,"commandId"|"digest"|"target">;
function bounded(text:string) {
 const clipped=text.slice(0,OUTPUT_BYTES+1);
 let bytes=0,end=0;for(const c of clipped){const n=Buffer.byteLength(c);if(bytes+n>OUTPUT_BYTES)break;bytes+=n;end+=c.length;}
 return {text:text.slice(0,end),truncated:end<text.length};
}
/** Completion synthesized by cold JSONL replay is not a terminal receipt. The owning runtime supplies that proof. */
export function executionTurnEvidence(r:Origin,rows:readonly ConversationRow[],terminal:boolean):ExecutionEvidence|null{
 const matches=rows.filter(row=>row.kind==="userInput"&&row.sourceCommandId===r.commandId&&row.clientId===commandClient(r));
 const input=matches[0];if(matches.length!==1||input?.kind!=="userInput"||input.guided||input.origin!=="realUser"||!r.target||executionInputDigest(r.target,input.text)!==r.digest)return null;
 const turn=rows.filter(row=>row.turnId===input.turnId);
 if(turn.filter(row=>row.kind==="userInput").length!==1)return null;
 const h=turn.find(row=>row.kind==="turnHeader");if(!h||h.origin==="backgroundResult"||(h.sourceCommandId&&h.sourceCommandId!==r.commandId))return null;
 // 投影行号是临时的：Pi 提交前后的 entityId 会变。非终态不能把临时行号钉成永久关联。
 if(h.state==="running")return {turnId:null,phase:"running"};
 if(!terminal)return {turnId:null,phase:"pending_verification"};
 const texts=turn.filter(row=>row.kind==="assistantText"&&row.state==="complete"&&!row.subagentSettlement);
 const last=texts.at(-1);
 const output=last?.kind==="assistantText"?last.text:undefined;
 // 相同用户输入可分叉出不同回答。回放必须同时匹配原命令、输入摘要、结局和原回答，不能只认父输入。
 const turnId=createHash("sha256").update(JSON.stringify([r.commandId,r.digest,h.state,output??null])).digest("hex");
 if(h.state!=="completedSuccess")return {turnId,phase:h.state==="failed"?"failed":"cancelled"};
 return {turnId,phase:"succeeded",...(output!==undefined?{output:bounded(output)}:{})};
}
/** The write belongs to the Session, not to the page or a cancellable runner read. */
export async function persistPluginTurnEnd(store:import("@picode/contracts").PluginReceiptStorePort,sessionId:string,rows:readonly ConversationRow[],id:string){
 const turn=rows.filter(row=>row.turnId===id);
 const users=turn.filter(row=>row.kind==="userInput");const input=users[0];
 if(users.length!==1||!input?.sourceCommandId||input.clientId!=="native-execution:"+input.sourceCommandId)return;
 const r=await store.byCommand(input.sourceCommandId);
 if(!r||r.op!=="submit"||r.sessionId!==sessionId)return;
 const fact=executionTurnEvidence(r,turn,true);if(!fact||fact.phase==="running"||fact.phase==="pending_verification")return;
 for(let old:PluginReceiptRecord|null=r;old&&old.phase!=="succeeded"&&old.phase!=="failed"&&old.phase!=="cancelled";old=await store.byRef(r.owner,r.ref)){
  if(old.turnId&&old.turnId!==fact.turnId)return;
  if(await store.change(old,{phase:fact.phase,sessionId,turnId:fact.turnId,cancelRequested:old.cancelRequested}))return;
 }
}
