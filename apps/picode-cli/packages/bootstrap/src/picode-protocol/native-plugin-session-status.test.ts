import assert from "node:assert/strict";
import test from "node:test";
import type {NativePluginBinding,NativePluginUiRunner} from "@picode/pi-host";
import {boundStatusAccess,sessionStatusSource} from "./native-plugin-session-status.js";

test("status uses only a current, separately bound live projection; no producer means no events", async () => {
 const binding={scope:{kind:"session",workspaceKey:"a",sessionId:"s"}} as NativePluginBinding;
 const owner={hosted:{projector:{getSnapshot:()=>({control:{phase:"completedSuccess",activeWorks:[{kind:"compact"}]},backgroundWorks:[]})},onDeltas:()=>()=>{}}, workspace:{workspaceKey:"a"}};
 const records = new Map([["s",owner]]) as unknown as Parameters<typeof sessionStatusSource>[0];
 assert.equal(sessionStatusSource(records,"b","s"),undefined);
 const source=sessionStatusSource(records,"a","s")!;
 let valid=true;
 const access=boundStatusAccess(()=>({read:source.read}),binding,()=>{if(!valid) throw new Error("revoked");})!;
 const signal=new AbortController().signal;
 assert.deepEqual(access.read({},signal),{state:"busy"});
 assert.throws(()=>access.read({sessionId:"b"},signal));
 assert.equal(await access.observe({} as NativePluginUiRunner,()=>true),undefined);
 valid=false;assert.throws(()=>access.read({},signal),/revoked/);
 records.clear();assert.throws(source.read);
});
