import assert from "node:assert/strict";
import {test} from "node:test";
import {namespaceForRecord} from "./native-plugin-runtime-generations.js";
test("shortcuts follow the installer-proven origin, never a manifest URL or another generation",()=>{
 const a={id:"review@m",name:"review",marketplace:"m",installPath:"/test",installedAt:"",scope:"user" as const,version:"1",source:{repo:"example"}};
 assert.notEqual(namespaceForRecord(a,"1"),namespaceForRecord(a,"2"));
 const b={...a,commandOrigin:"a".repeat(64)};
 assert.equal(namespaceForRecord(b,"1"),namespaceForRecord({...b,version:"2"},"2"));
 assert.notEqual(namespaceForRecord(b,"1"),namespaceForRecord({...b,commandOrigin:"b".repeat(64)},"1"));
});
