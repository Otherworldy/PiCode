import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SqliteSessionStore } from "../sqlite-session-store.js";

test("two Session owners share one pre-creation reservation and only one dispatch claim survives a cold reopen",async t=>{
 const dir=await mkdtemp(join(tmpdir(),"picode-plugin-receipts-"));
 const open=()=>new SqliteSessionStore({dbPath:join(dir,"session.db")});
 const a=open(), b=open(); t.after(async()=>{await rm(dir,{recursive:true,force:true});});
 const origin={owner:"installation-in-A",op:"create" as const,key:"attempt",digest:"hash",target:null,
 ref:"ps_first",commandId:"command",sessionId:null,expiresAt:1000};
 try{
  const [one,two]=await Promise.all([a.pluginReceipts.reserve(origin),b.pluginReceipts.reserve({...origin,ref:"ps_next",commandId:"other"})]);
  assert.equal(one.record.ref,two.record.ref);assert.notEqual(one.inserted,two.inserted);
  assert.equal(await b.pluginReceipts.byRef("installation-in-B",one.record.ref),null);
  const changes={phase:"dispatching" as const,sessionId:null,turnId:null,cancelRequested:false};
  const claimed=await Promise.all([a,b].map(s=>s.pluginReceipts.change(one.record,changes)));
  assert.equal(claimed.filter(Boolean).length,1);
  assert.equal((await b.pluginReceipts.byKey(origin.owner,origin.key))?.sequence,1);
 }finally{a.close();b.close();}
 const c=open();try {
   const recovered=await c.pluginReceipts.byKey(origin.owner,origin.key);
   assert.equal(recovered?.phase,"dispatching");assert.equal(recovered?.commandId,"command");
   assert.equal((await c.pluginReceipts.reserve({...origin,digest:"changed"})).record.digest,"hash");
 }finally{c.close();}
});