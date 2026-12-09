import assert from "node:assert/strict";
import test from "node:test";
import {HandoffOffers} from "./native-plugin-handoff-offers.js";
test("consent is scoped to what was displayed, one client, grant and Session generation; a second client cannot consume it",()=>{
 let now=1,live=true;const offers=new HandoffOffers(()=>now);
 const key=["desktop","generation-1","workspace-A","session-A","plugin","contribution","view","action"];
 const id=offers.issue(key,()=>live);assert.equal(offers.take(id,["phone",...key.slice(1)]),false);assert.equal(offers.take(id,key),true);assert.equal(offers.take(id,key),false);
 const old=offers.issue(key,()=>live);live=false;assert.equal(offers.take(old,key),false);live=true;assert.equal(offers.take(old,key),false);
 const expired=offers.issue(key,()=>true);now+=300001;assert.equal(offers.take(expired,key),false);
});
