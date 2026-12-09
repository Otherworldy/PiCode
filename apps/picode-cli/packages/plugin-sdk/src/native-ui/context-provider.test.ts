import assert from "node:assert/strict";import test from "node:test";
import {definePluginGui} from "../gui.js";
test("workspace providers require negotiated bounded reads and session legacy declarations remain valid",()=>{
 const actions=["searchReferences","previewReference"].map(id=>({id,title:id,access:"read" as const}));
 const base={id:"tickets",slot:"session.composer.contextProvider",scope:"workspace" as const,contextReferenceVersion:1 as const,runner:"provider.mjs",view:{type:"text" as const,text:"Tickets"},actions};
 for(const scope of ["workspace","session"] as const)assert.equal(definePluginGui({surfaces:[{...base,scope}]}).contributions.entries[0].contextReferenceVersion,1);
 for(const override of [{contextReferenceVersion:2},{contextReferenceVersion:undefined},{runner:undefined},{actions:[actions[0]]},{actions:[actions[0],{...actions[1],gesture:true}]},{actions:[actions[0],{...actions[1],access:"write"}]},{slot:"workspace.sidePane.tab"}])assert.throws(()=>definePluginGui({surfaces:[{...base,...override} as typeof base]}));
 assert.doesNotThrow(()=>definePluginGui({surfaces:[{...base,scope:"session",contextReferenceVersion:undefined,runner:undefined}]}));
});
