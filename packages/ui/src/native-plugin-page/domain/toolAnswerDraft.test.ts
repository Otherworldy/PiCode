import {it,expect} from "vitest";
import {AnswerDraft} from "./toolAnswerDraft.js";
it("two identical labels retain distinct values; freeze excludes later page edits and unready uploads",()=>{
 const d=new AnswerDraft({version:1,title:"T",fields:[{id:"a",label:"Same",accepts:["text"]},{id:"b",label:"Same",accepts:["text","image"]}]});
 d.edit({op:"draft",fieldId:"a",text:"A"});d.edit({op:"draft",fieldId:"b",text:"B"});
 expect(()=>d.edit({op:"draft",fieldId:"a",images:["forged"]})).toThrow();
 expect(()=>d.edit({op:"confirm",trusted:true})).toThrow();
 d.images.push({key:"k",field:"b",name:"pic",url:"blob:foo",controller:new AbortController()});
 expect(()=>d.freeze(false)).toThrow();d.images[0]!.ref="td_"+"a".repeat(32) as `td_${string}`;
 const a=d.freeze(false);expect(a).toEqual({status:"submitted",answers:[{fieldId:"a",text:"A"},{fieldId:"b",text:"B",images:[d.images[0]!.ref]}]});
 expect(()=>d.edit({op:"draft",fieldId:"a",text:"secret"})).toThrow();
 expect(d.snapshot().fields[0]?.text).toBe("A");
});
it("keeps only local values and files for rebinding, never old refs or a confirmation",()=>{
 const req={version:1 as const,title:"Recovery",fields:[{id:"first",label:"A",accepts:["text"] as const},{id:"second",label:"B",accepts:["image"] as const}]};
 const d=new AnswerDraft(req);d.edit({op:"draft",fieldId:"first",text:"kept"});
 const file=new File(["local bytes"],"same.png",{type:"image/png"});
 d.images.push({key:"old",field:"second",file,name:file.name,url:"blob:old",ref:"td_old",controller:new AbortController()});
 d.freeze(false);
 const local=d.checkpoint();
 expect(Object.keys(local.images[0]!).sort()).toEqual(["field","file"]);
 expect(local.images[0]?.file).toBe(file);
 expect(JSON.stringify(local)).not.toMatch(/td_|blob:old|token|proof|frozen/);
 const next=new AnswerDraft(req,local);expect(next.frozen).toBe(false);
 expect(next.snapshot().fields[0]?.text).toBe("kept");expect(next.images).toEqual([]);
 expect(new AnswerDraft(req).snapshot().fields.every(f=>f.imageCount===0&&!f.text)).toBe(true);
});
