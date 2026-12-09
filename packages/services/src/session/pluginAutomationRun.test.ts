import {mkdtemp,rm} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {describe,it,expect} from "vitest";
import {AutomationRepo} from "./automationRepo.js";
import {AutomationService} from "./automationService.js";

describe("plugin manual action receipts",()=>{it("deduplicates in the claim transaction even after run deletion, expiry and restart",async()=>{
 const dir=await mkdtemp(join(tmpdir(),"picode-manual-"));let repo=new AutomationRepo(join(dir,"tasks.sqlite"),5000),service=new AutomationService(repo);
 const key=(offset=0)=>{const h=(Date.now()+offset).toString(16).padStart(12,"0");return h.slice(0,8)+"-"+h.slice(8)+"-7000-8000-000000000000";};
 const k=key(),owner="a".repeat(64),scope={workspacePath:"/alpha"};
 const call=(id:string,op:"run"|"lookup"="run",other=k,workspace=scope)=>service.runNow(id,workspace,{op,key:other,owner,authorize(){}});
 try{
  const create=(title:string)=>service.create({...scope,title,prompt:"private",cronExpr:"*/5 * * * *",recurring:true});
  const a=await create("A"),b=await create("B");
  expect((await call(a.automationId,"run",k,{workspacePath:"/beta"})).reply.status).toBe("unavailable");
  const [first,second]=await Promise.all([call(a.automationId),call(a.automationId)]);
  expect(first.reply).toEqual(second.reply);expect([first,second].filter(r=>r.claim)).toHaveLength(1);
  expect(first.reply.status).toBe("accepted");expect((await service.listRuns(a.automationId,scope))).toHaveLength(1);
  expect((await call(b.automationId)).reply.status).toBe("conflict");
  expect((await call(a.automationId,"run",key(-500))).reply.status).toBe("unavailable");
  const runId=(await service.listRuns(a.automationId,scope))[0]!.runId;await service.deleteRun(runId,scope);await repo.releaseClaim(a.automationId);
  repo.close();repo=new AutomationRepo(join(dir,"tasks.sqlite"),5000);service=new AutomationService(repo);
  expect(await call(a.automationId,"lookup")).toEqual({reply:first.reply});
  expect(await call(a.automationId)).toEqual({reply:first.reply});
  expect((await call(a.automationId,"run",key(-86_401_000))).reply.status).toBe("pending_verification");
  expect(await service.listRuns(a.automationId,scope)).toEqual([]);
 }finally{repo.close();await rm(dir,{recursive:true,force:true});}
});});
