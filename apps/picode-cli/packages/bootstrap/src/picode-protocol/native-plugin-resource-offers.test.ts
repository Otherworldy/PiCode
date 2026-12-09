import assert from "node:assert/strict";
import {test} from "node:test";
import {ResourceOffers} from "./native-plugin-resource-offers.js";
test("issued resource is usable only with original page, epoch, version and trusted confirmation",async()=>{
 let now=1000,epoch="a",version="one",reads=0;
 const page={},other={},offers=new ResourceOffers(()=>now);
 const run=(p:object,intent:Parameters<ResourceOffers["request"]>[1],trusted=false)=>offers.request(p,intent,{trusted,epoch:()=>epoch,read:async()=>{reads++;return {version,label:"docs/a",destination:{kind:"file",title:"a",content:"1\n2",startLine:1,endLine:1}};}});
 const issued=await run(page,{op:"issue",selection:{kind:"file",path:"docs/a"}});assert.equal(issued.kind,"reference");
 const ref={resourceRef:issued.resourceRef,startLine:2};
 assert.equal((await run(other,{op:"preview",use:ref})).kind,"stale");
 assert.equal((await run(page,{op:"confirm",use:ref})).kind,"denied");assert.equal(reads,1);
 assert.equal((await run(page,{op:"preview",use:ref})).kind,"preview");
 assert.equal((await run(page,{op:"confirm",use:ref},true)).kind,"destination");
 version="new";assert.equal((await run(page,{op:"confirm",use:ref},true)).kind,"stale");
 epoch="b";assert.equal((await run(page,{op:"preview",use:ref})).kind,"stale");
 epoch="a";version="one";now+=310_000;assert.equal((await run(page,{op:"confirm",use:ref},true)).kind,"stale");
});