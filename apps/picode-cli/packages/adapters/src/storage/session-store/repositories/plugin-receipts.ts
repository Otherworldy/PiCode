import type {DatabaseSync} from "node:sqlite";
import type {PluginReceiptRecord,PluginReceiptStorePort} from "@picode/contracts";
const select="select owner,attempt_key as key,op,digest,target,ref,command_id as commandId,session_id as sessionId,turn_id as turnId,phase,sequence,cancel_requested as cancelRequested,expires_at as expiresAt from plugin_operation_receipt";
function record(row:unknown):PluginReceiptRecord|null {
 if(!row)return null;
 const saved=row as PluginReceiptRecord;
 return {...saved,cancelRequested:Boolean(saved.cancelRequested)};
}
export function createPluginReceiptStore(db:DatabaseSync):PluginReceiptStorePort {
 const key=(owner:string,attempt:string)=>record(db.prepare(select+" where owner=? and attempt_key=?").get(owner,attempt));
 const ref=(owner:string,id:string)=>record(db.prepare(select+" where owner=? and ref=?").get(owner,id));
 return {
  async byCommand(id){return record(db.prepare(select+" where command_id=?").get(id));},
  async byKey(owner,attempt){return key(owner,attempt);},async byRef(owner,id){return ref(owner,id);},
  async reserve(r){
   const result=db.prepare("insert into plugin_operation_receipt(owner,attempt_key,op,digest,target,ref,command_id,session_id,expires_at) values(?,?,?,?,?,?,?,?,?) on conflict(owner,attempt_key) do nothing").run(r.owner,r.key,r.op,r.digest,r.target,r.ref,r.commandId,r.sessionId,r.expiresAt);
   const saved=key(r.owner,r.key);
   if(!saved)throw new Error("Plugin receipt reservation not committed");
   return {inserted:Number(result.changes)===1,record:saved};
  },
  async change(old,state){
   const row=db.prepare("update plugin_operation_receipt set phase=?,session_id=?,turn_id=?,cancel_requested=?,sequence=sequence+1 where owner=? and ref=? and sequence=? returning owner,attempt_key as key,op,digest,target,ref,command_id as commandId,session_id as sessionId,turn_id as turnId,phase,sequence,cancel_requested as cancelRequested,expires_at as expiresAt").get(state.phase,state.sessionId,state.turnId,Number(state.cancelRequested),old.owner,old.ref,old.sequence);
   return record(row);
  }
 };
}