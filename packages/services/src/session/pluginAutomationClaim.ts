import type {DatabaseSync} from "node:sqlite";
import {pluginExecutionKeyWindow,type ManualActionFrame,type ManualActionReply} from "@picode/shared";

export type PluginManualAction=Pick<ManualActionFrame,"op"|"key"|"owner"|"expectedUpdatedAt">&{authorize():void};
export interface PluginManualResult<T>{reply:ManualActionReply;claim?:T}
const table="plugin_automation_receipts";

/** Runs inside AutomationRepo's manual claim transaction. No prompt, task body or foreign key to deletable history. */
export function inspectPluginManualClaim(db:DatabaseSync,workspace:string|undefined,id:string,action:PluginManualAction,now:number):ManualActionReply|undefined{
 action.authorize();
 if(!workspace||!/^[a-f0-9]{64}$/u.test(action.owner))return {status:"unavailable"};
 const bounds=pluginExecutionKeyWindow(action.key,now);
 if(bounds.error)return {status:bounds.error==="expired"?"pending_verification":"unavailable"};
 const row=db.prepare(`SELECT automation,run_ref FROM ${table} WHERE workspace=? AND owner=? AND action_key=?`).get(workspace,action.owner,action.key);
 if(row)return row.automation===id?{status:"accepted",runRef:String(row.run_ref),expiresAt:bounds.expiresAt!}:{status:"conflict"};
 if(action.op==="lookup")return {status:"pending_verification"};
}
export function persistPluginManualClaim(db:DatabaseSync,workspace:string,id:string,runRef:string,action:PluginManualAction,now:number):ManualActionReply{
 action.authorize();
 const {expiresAt}=pluginExecutionKeyWindow(action.key,now);if(!expiresAt)throw Error("Action key expired");
 db.prepare(`INSERT INTO ${table} (workspace,owner,action_key,automation,run_ref,expires_at) VALUES(?,?,?,?,?,?)`).run(workspace,action.owner,action.key,id,runRef,expiresAt);
 db.prepare(`DELETE FROM ${table} WHERE expires_at<=?`).run(now);
 return {status:"accepted",runRef,expiresAt};
}
