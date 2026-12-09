import {readFile,readdir,writeFile,rm} from "node:fs/promises";
import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {setTimeout as delay} from "node:timers/promises";
import assert from "node:assert/strict";

async function reviewPage(page) {
  await page.getByTestId("composer-workspace-trigger").filter({hasText:"project-alpha"}).waitFor();
  await page.getByTestId("chat-model-select-trigger").click();
  await page.getByRole("menuitem",{name:"Open review",exact:true}).click();
  const frame=page.frameLocator('iframe[title="Review receipts"]');
  await frame.getByRole("status").filter({hasText:/^Ready$/}).waitFor();
  return frame;
}
async function call(f,id,expected) {
  const previous=await f.locator("#response").textContent();
  await f.locator("#"+id).click();
  await f.locator("#"+id+":not(:disabled)").waitFor();
  const raw=await f.locator("#response").textContent();
  assert.ok(raw&&raw!=="Ready",JSON.stringify({id,previous,raw}));
  const result=JSON.parse(raw);
  assert.equal(result.kind,expected,JSON.stringify({id,result}));return result;
}
export async function verifyPublicApis({desktop,phone,restart,modelCalls,workspace,fixtureCommit,settings}) {
  const reviewText="Review E2E once: list one finding";
  const called=()=>modelCalls.filter(ms=>ms.some(m=>m.role==="user"&&JSON.stringify(m.content).includes(reviewText))).length;
  async function activationCount(){
    const logs=join(settings,"..","cli","log"),files=await readdir(logs).catch(()=>[]);
    const lines=(await Promise.all(files.filter(x=>x.endsWith(".jsonl")).map(x=>readFile(join(logs,x),"utf8")))).join("\n").split("\n");
    return lines.filter(line=>{try{const e=JSON.parse(line);return e.message==="native plugin workspace activation completed"&&e.context?.pluginId==="review-run@picode-local";}catch{return false;}}).length;
  }
  // The workspace is open but no plugin surface or chat has been opened.
  const until=Date.now()+12_000;while(!await activationCount()&&Date.now()<until)await delay(100);
  const coldActivations=await activationCount();assert.equal(coldActivations,1,"one activation before any panel");
  const p=await reviewPage(desktop);
  await call(p,"observe","watching");
  await writeFile(join(workspace,"docs","line-change.txt"),"visible");await writeFile(join(workspace,"no-report.txt"),"excluded");
  let events=[];const deadline=Date.now()+5000;while(!events.length&&Date.now()<deadline){const r=await call(p,"observe","batch");assert.equal(r.reset,false);events=r.changes;await delay(50);}
  assert.deepEqual(events,[{path:"docs/line-change.txt",kind:"added"}]);await rm(join(workspace,"docs","line-change.txt"));console.log("PASS cold no-panel activation and prefix-filtered file event",events);

  const {sessionRef}=await call(p,"create","session");
  const key=await p.locator("#key").inputValue();
  await p.locator("#text").fill(reviewText);
  const {snapshot}=await call(p,"submit","snapshot");
  let pair=await phone(), mobile=await reviewPage(pair.page);
  const demo=async(f,id)=>(await call(f,id,"demo")).result;
  const old=(await demo(p,"readState")).revision;
  assert.match(old,/^[a-f0-9]{64}$/u);
  assert.equal((await demo(mobile,"readState")).revision,old);
  await p.locator("#provider").fill("context-fixture");await p.locator("#model").fill("context-model");
  const before=modelCalls.length;
  assert.deepEqual((await demo(p,"extract")).object,{summary:"local finding"});
  assert.equal((await demo(p,"storeObject")).status,"ok");
  assert.equal((await demo(mobile,"storeObject")).status,"conflict");
  assert.equal((await demo(mobile,"readState")).values.summary,"local finding");
  await p.locator("#prompt").fill("bad object");
  assert.equal((await demo(p,"extract")).code,"invalid_output");assert.equal(modelCalls.length,before+2);
  assert.deepEqual(await demo(p,"oldRead"),{values:{summary:"local finding",indexedDocs:1}});
  assert.deepEqual(await demo(p,"oldWrite"),{status:"ok",appliedKeys:["summary"]});
  assert.equal((await demo(p,"textOnly")).text,"Fixture answer");
  assert.deepEqual(await demo(p,"gitHead"),{view:"head",state:"branch",branch:"review-fixture",oid:fixtureCommit});
  console.log("PASS negotiated HEAD, structured model, legacy responses, shared two-client CAS and invalid object without retry");
  async function lookup(f){
    await f.locator("#sessionRef").fill(sessionRef);await f.locator("#key").fill(key);
    const r=await call(f,"lookup","snapshot");assert.equal(r.snapshot.executionRef,snapshot.executionRef);return r.snapshot;
  }
  await lookup(mobile);
  await pair.page.reload({waitUntil:"domcontentloaded"});
  const back=pair.page.getByRole("button",{name:/返回工作区|Back to workspace/i});
  await Promise.race([back.waitFor(),pair.page.getByTestId("chat-model-select-trigger").waitFor()]);
  if(await back.isVisible())await back.click();
  mobile=await reviewPage(pair.page);
  let latest=await lookup(mobile);
  const end=Date.now()+25_000;
  while(latest.phase!=="succeeded"&&Date.now()<end){
    assert.ok(!["failed","cancelled"].includes(latest.phase),JSON.stringify(latest));
    latest=(await call(mobile,"get","snapshot")).snapshot;
  }
  assert.equal(latest.phase,"succeeded",JSON.stringify(latest));
  assert.equal((await call(mobile,"result","output")).text,"Fixture answer");
  const v3=(await call(p,"registerDecision","decision")).item;
  const refresh=async(page,version)=>{
    await page.getByTestId("decision-refresh").click();
    await page.getByTestId("plugin-decision-control").getByText("Review proposal "+version,{exact:true}).waitFor();
  };
  await refresh(desktop,"v3");await refresh(pair.page,"v3");
  await p.locator("#version").fill("v4");
  const v4=(await call(p,"registerDecision","decision")).item;assert.notEqual(v4.decisionRef,v3.decisionRef);
  await pair.page.getByRole("button",{name:"Approve design",exact:true}).click();
  await pair.page.locator('[data-testid="decision-outcome"][data-state="superseded"]').waitFor();
  await refresh(desktop,"v4");await refresh(pair.page,"v4");
  await Promise.all([desktop.getByRole("button",{name:"Approve design",exact:true}).click(),pair.page.getByRole("button",{name:"Request changes",exact:true}).click()]);
  for(const page of [desktop,pair.page])await page.locator('[data-testid="decision-outcome"][data-state="answered"]').waitFor();
  const receipt=await desktop.getByTestId("decision-outcome").getAttribute("data-receipt");
  assert.ok(receipt);assert.equal(await pair.page.getByTestId("decision-outcome").getAttribute("data-receipt"),receipt);
  const agreed=(await call(p,"getDecision","decision")).item;
  assert.equal(agreed.receiptId,receipt);
  await p.locator("#listTasks").click();
  await p.locator("#tasks option").first().waitFor({state:"attached"});
  await p.locator("#runTask").click();await desktop.getByTestId("resource-accept").click();
  await p.locator("#response").filter({hasText:'"accepted"'}).waitFor();
  const manual=JSON.parse(await p.locator("#response").textContent()).receipt;
  await p.locator("#lookupTask").click();await p.locator("#response").filter({hasText:manual.runRef}).waitFor();
  const db=new DatabaseSync(join(settings,"tasks-index.sqlite"),{readOnly:true});
  try {
    assert.equal(db.prepare("SELECT count(*) AS n FROM plugin_automation_receipts WHERE run_ref = ?").get(manual.runRef).n,1);
    assert.equal(db.prepare("SELECT count(*) AS n FROM automation_runs WHERE automation_id=(SELECT automation FROM plugin_automation_receipts WHERE run_ref=?)").get(manual.runRef).n,1);
  } finally {db.close();}
  console.log("PASS trusted manual confirmation and lookup",manual.runRef);
  const savedRevision=(await demo(p,"readState")).revision;
  const oldPid=pair.pid;
  assert.equal(await activationCount(),coldActivations,"reconnect must not reactivate");
  const fresh=await restart();pair=await phone();assert.notEqual(pair.pid,oldPid);
  mobile=await reviewPage(pair.page);
  assert.equal((await demo(mobile,"readState")).revision,savedRevision);
  await mobile.locator("#decisionRef").fill(v4.decisionRef);
  const after=(await call(mobile,"getDecision","decision")).item;
  assert.deepEqual(after,agreed);
  console.log("PASS replaced v3, concurrent authenticated desktop/mobile choices, and cold receipt reread",JSON.stringify({version:after.contentVersion,receipt:after.receiptId,selected:after.selected}));
  const restored=await lookup(mobile);assert.equal(restored.phase,"succeeded");assert.equal(restored.resultRef,latest.resultRef);
  assert.equal((await call(mobile,"result","output")).text,"Fixture answer");assert.equal(called(),1);
  assert.equal(await activationCount(),coldActivations+1,"one new cold generation");
  await pair.page.getByTestId("plugin-pane-dialog-close").click();
  await pair.page.keyboard.press("Control+k");
  await pair.page.getByText("Inspect workspace review",{exact:true}).first().click();
  const nav=pair.page.frameLocator('iframe[title="Review receipts"]');
  await ready(nav);
  await confirmLocation(pair.page,nav,"diff");
  await pair.page.getByText("Prior fixture marker",{exact:false}).first().waitFor();
  assert.equal(await fresh.getByText("Prior fixture marker",{exact:false}).count(),0);
  await pair.page.keyboard.press("Control+k");
  await pair.page.getByText("Inspect workspace review",{exact:true}).first().click();
  await ready(nav);
  await confirmLocation(pair.page,nav,"locate");
  await pair.page.getByText("Visible fixture line two",{exact:false}).first().waitFor();
  assert.equal(await fresh.getByText("Visible fixture line two",{exact:false}).count(),0);
  console.log("PASS negotiated commit",fixtureCommit,"and phone opened the matching diff and authorized lines; desktop unchanged");

  await checkMessageBinding(fresh, pair.page);
  const unpaired=await fetch(new URL("/api/mobile-remote/workspaces",pair.page.url()),{signal:AbortSignal.timeout(3000)});
  assert.equal(unpaired.status,401);
  console.log("PASS unpaired client denied before workspace discovery");
  console.log("PASS review ZIP: desktop submit, paired reconnect, Host restart, same execution and result, one model call.",JSON.stringify({executionRef:snapshot.executionRef,phase:restored.phase,calls:called()}));
  return [oldPid,pair.pid];
}

async function ready(frame){
  await frame.getByRole("status").filter({hasText:/^Ready$/}).waitFor();
}
async function confirmLocation(page,frame,id){
  await frame.locator("#"+id).click();
  const confirm=page.getByTestId("resource-accept");
  await Promise.race([confirm.waitFor(),frame.locator("#response").filter({hasText:/^\{/}).waitFor().then(async()=>{throw Error("Resource not presented: "+await frame.locator("#response").textContent());})]);
  await confirm.click();
}
async function checkMessageBinding(page,other){
  const body="Fixture message to locate by stable identity";
  const editor=page.locator('[contenteditable="true"][role="textbox"]:visible').first();
  await editor.fill(body);
  if(!await page.getByTestId("v4-model-config").getAttribute("data-thought")){
    await page.getByTestId("chat-thought-level-select-trigger").click();
    await page.getByRole("option",{name:/^(关闭|off)$/i}).click();
  }
  await page.getByTestId("v4-composer-send").click();
  await page.getByText("Fixture answer",{exact:true}).first().waitFor({timeout:30000});
  await page.keyboard.press("Control+,");
  await page.getByTestId("settings-section-nav-shortcuts").click();
  const record=page.locator('[data-testid^="settings-shortcut-bind-plugin:"][data-testid$=":locate-message-unassigned"]');
  await record.click();await page.keyboard.press("Control+Shift+y");
  await page.locator('[data-testid^="settings-shortcut-bind-plugin:"][data-testid$=":locate-message-0"]').waitFor();
  await page.getByTestId("settings-back-button").click();
  await page.getByTestId("chat-model-select-trigger").focus();
  await page.keyboard.press("Control+Shift+y");
  const message=page.frameLocator('iframe[title="Review message"]');
  await ready(message);await confirmLocation(page,message,"message");
  await page.waitForFunction(text=>[...(CSS.highlights?.get("zcode-v4-conversation-search-result")??[])].some(range=>range.toString().includes(text)),body,{timeout:10000});
  assert.equal(await other.frameLocator('iframe[title="Review message"]').locator("#message").count(),0);
  await page.getByTestId("chat-model-select-trigger").focus();
  await page.keyboard.press("Control+Shift+y");
  await ready(message);
  await confirmLocation(page,message,"session");
  await page.getByTestId("plugin-pane-dialog-close").waitFor({state:"hidden"});
  await page.getByText(body,{exact:true}).first().waitFor();
  console.log("PASS user-bound desktop shortcut locates the verified message and its frozen session; paired viewer stays independent");
}
