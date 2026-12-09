/** Private to the Session owner; never supplied by plugins or external CommandEnvelopes. */
export type PluginReceiptPhase = "reserved"|"dispatching"|"bound"|"queued"|"running"|"succeeded"|"failed"|"cancelled"|"pending_verification";
export interface PluginReceiptReservation {
 owner:string; op:"create"|"bind"|"submit"; key:string; digest:string; ref:string; target:string|null;
 sessionId:string|null; commandId:string; expiresAt:number;
}
export interface PluginReceiptState { phase:PluginReceiptPhase; sessionId:string|null; turnId:string|null; cancelRequested:boolean; }
export interface PluginReceiptRecord extends PluginReceiptReservation,PluginReceiptState { sequence:number; }
export interface PluginReceiptStorePort {
 reserve(input:PluginReceiptReservation):Promise<{inserted:boolean;record:PluginReceiptRecord}>;
 byCommand(commandId:string):Promise<PluginReceiptRecord|null>;
 byKey(owner:string,key:string):Promise<PluginReceiptRecord|null>;
 byRef(owner:string,ref:string):Promise<PluginReceiptRecord|null>;
 change(expected:Pick<PluginReceiptRecord,"owner"|"ref"|"sequence">, state:PluginReceiptState):Promise<PluginReceiptRecord|null>;
}
