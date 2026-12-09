import assert from "node:assert/strict";
import {join} from "node:path";
import {createHash} from "node:crypto";
import {glob,readFile,rm,writeFile} from "node:fs/promises";
import {PNG} from "pngjs";
import {selectComposerEffort} from "./composer-picker-test-utils.mjs";

const box=p=>p.getByTestId("tool-answer");
const history=p=>p.getByTestId("tool-answer-history");
const legacyOption=p=>p.locator('[data-elicitation-dialog-card="true"]').getByRole("option",{name:/Alpha/});
async function removeFixturePhoneAsset(root){
 const records=[];
 for await(const path of glob("**/*.jsonl",{cwd:join(root,"profile/.pi/agent/sessions")})){
   const rows=(await readFile(join(root,"profile/.pi/agent/sessions",path),"utf8")).trim().split("\n").map(l=>JSON.parse(l));
   for(const r of rows)if(r.customType==="picode-tool-interaction-accepted-v1"&&r.data?.toolCallId==="call_PHONE"){
     const ref=r.data.summary.fields.flatMap(f=>f.images??[])[0]?.ref;
     assert.match(ref,/^ta_[0-9a-f-]{36}$/);
     records.push(join(root,"fixture-temp","picode-prompt-images",createHash("sha256").update(rows[0].id).digest("hex"),ref.slice(3)+"-answer-image"));
   }
 }
 assert.equal(records.length,1);await rm(records[0]);
}
const note=async(p,txt)=>{
 const frame=p.frameLocator('iframe[title="Review evidence"]');
 const field=frame.locator("textarea").first();await field.fill(txt);await field.press("Tab");
};
async function begin(p,kind){
 const ed=p.locator('[contenteditable="true"][role="textbox"]:visible').first();
 await ed.fill("CAPTURE_"+kind);
 // 已有会话重新挂载时可能没有草稿档位；与真实用户一样明确选择后再发送。
 if(!await p.getByTestId("v4-model-config").getAttribute("data-thought"))await selectComposerEffort(p,"off");
 await p.getByTestId("v4-composer-send").click();
 const target=kind.startsWith("LEGACY")?legacyOption(p):box(p);
 const allowOnce=p.locator('[data-permission-option-kind="allowOnce"]');
 await target.or(allowOnce).first().waitFor({timeout:40000});
 // 测试插件的安装授权不替代模型工具权限；通过真实的「仅本次」按钮应答。
 if(await allowOnce.isVisible())await allowOnce.press("Enter");
 await target.waitFor({timeout:25000});
}
async function review(p){
 const b=box(p);await b.getByRole("button",{name:/核对答案|Review answers/i}).click();
 await b.getByRole("button",{name:/^确认$|^Confirm$/i}).waitFor();
}
const confirm=p=>box(p).getByRole("button",{name:/^确认$|^Confirm$/i}).click();
async function image(p,code){
 const data=await p.evaluate(code=>{
   const canvas=document.createElement("canvas");canvas.width=560;canvas.height=228;
   const ctx=canvas.getContext("2d"),b=ctx.createImageData(560,228);let s=122091;
   for(let i=0;i<b.data.length;i+=4){s=(Math.imul(s,1664525)+1013904223)>>>0;b.data[i]=s&255;b.data[i+1]=(s>>>12)&255;b.data[i+2]=(s>>>23)&255;b.data[i+3]=255;}
   ctx.putImageData(b,0,0);ctx.fillStyle="white";ctx.fillRect(4,4,460,58);ctx.fillStyle="black";ctx.font="13px monospace";ctx.fillText("Build error: assertion failed",12,24);ctx.fillText(code,12,45);
   return canvas.toDataURL("image/png").split(",")[1];
 },code);
 const bytes=Buffer.from(data,"base64");assert.ok(bytes.length>65536);return bytes;
}
async function paste(app,page,bytes){
 // 只在夹具进程内暂存剪贴板；用户若在此期间另行复制，不覆盖其新内容。
 await app.evaluate(({clipboard,nativeImage},b)=>{
   const prior=clipboard.availableFormats().map(k=>[k,clipboard.readBuffer(k)]);
   clipboard.writeImage(nativeImage.createFromBuffer(Buffer.from(b,"base64")));
   const own=clipboard.readImage().toPNG();
   globalThis.restoreEvidenceClipboard=()=>{if(!clipboard.readImage().toPNG().equals(own))return;clipboard.clear();for(const [type,value] of prior)clipboard.writeBuffer(type,value);};
 },bytes.toString("base64"));
 try{const field=box(page).locator('[data-answer-field="screen"]');await field.focus();await page.keyboard.press(process.platform==="darwin"?"Meta+v":"Control+v");await field.locator("img").waitFor();}
 finally{await app.evaluate(()=>globalThis.restoreEvidenceClipboard?.());}
}
export async function verifyEvidence({desktop,phone,app,modelCalls,offeredTools,evidence,root,restart}){
 const button=box(desktop);await begin(desktop,"DESKTOP");
 await note(desktop,"Review on desktop");
 const a=await image(desktop,"R9-X21"),b=await image(desktop,"K8-H47");
 await paste(app,desktop,a);await note(desktop,"Review on desktop");
 assert.equal(await button.locator('[data-answer-field="screen"] img').count(),1);
 await review(desktop);await button.screenshot({path:join(root,"desktop-review.png")});await confirm(desktop);
 await button.waitFor({state:"hidden"});await history(desktop).locator("img").first().waitFor({timeout:20000});
 async function checked(key,expected){
   const id="call_"+key;const deadline=Date.now()+12000;let found=[];
   do{found=modelCalls.flatMap(ms=>(ms.at(-1)?.content??[])).filter(b=>b?.type==="tool_result"&&b.tool_use_id===id);
   if(found.length)break;await new Promise(r=>setTimeout(r,100));}while(Date.now()<deadline);
   assert.equal(found.length,1,key);
   if(key==="REVOKE"){assert.equal(found[0].is_error,true);console.log("PASS REVOKE original tool failed, no submission");return;}
   assert.notEqual(found[0].is_error,true,`${key}: tool failed`);
   const content=found[0].content, blocks=typeof content==="string"?[{type:"text",text:content}]:content;
   if(key.startsWith("LEGACY"))assert.equal(blocks.map(x=>x.text).join(""),"Legacy answered");
   if(key==="CANCEL")assert.equal(blocks.map(x=>x.text).join(""),"Review cancelled.");
   if(key==="RACE")assert.ok(["Left","Right"].includes(blocks.filter(x=>x.type==="text").map(x=>x.text).join("")));
   if(key==="DISCONNECT")assert.equal(blocks.filter(x=>x.type==="text").map(x=>x.text).join(""),"Desktop after disconnect");
   if(expected){
     const idx=blocks.findIndex(x=>x.type==="image");assert.ok(idx>0);assert.equal(blocks[idx-1].text,"Observed behavior");
     assert.equal(blocks.filter(x=>x.type==="image").length,1);assert.equal(blocks[idx].source.media_type,"image/png");
     assert.deepEqual(PNG.sync.read(Buffer.from(blocks[idx].source.data,"base64")).data,PNG.sync.read(expected).data);
   }
   console.log("PASS",key,"one original tool result",expected?"pixels verified":"text");
 }
 await checked("DESKTOP",a);
 const pair=await phone(),mobile=pair.page;
 async function selectSession(p){
   if(await history(p).first().isVisible())return;
   // 窄屏收起的抽屉仍在 DOM 中，isVisible 并不表示任务能被点击。
   const task=p.locator("li[data-task-id]").filter({hasText:"CAPTURE_DESKTOP"}).first();
   if(await p.evaluate(()=>matchMedia("(max-width: 767px)").matches)){
     await p.getByRole("button",{name:/切换侧边栏|Toggle sidebar/i}).first().click();
   }
   await task.click({timeout:10000});
 }
 await selectSession(mobile);await begin(desktop,"PHONE");await box(mobile).waitFor();
 const file=box(mobile).locator('[data-answer-field="screen"] input[type=file]');
 const firstFile=join(root,"evidence-one.png"),secondFile=join(root,"evidence-two.png");
 await Promise.all([writeFile(firstFile,a),writeFile(secondFile,b)]);
 // 文件选择器走浏览器原生 change；注入内存 File 的合成事件不代表用户选图。
 const [chooser]=await Promise.all([mobile.waitForEvent("filechooser"),file.click()]);
 await chooser.setFiles([firstFile,secondFile]);
 const remove=box(mobile).getByRole("button",{name:/移除|Remove/i});
 await remove.nth(1).waitFor();await remove.first().click();
 await box(mobile).locator('[data-answer-field="screen"] img').waitFor();await review(mobile);
 await box(mobile).screenshot({path:join(root,"paired-review.png")});await app.evaluate(()=>globalThis.armAnswerAckLoss());
 await confirm(mobile);await checked("PHONE",b);
 await mobile.waitForFunction(()=>!document.querySelector('[data-testid="tool-answer"]'));
 const ack=await app.evaluate(()=>globalThis.answerAckStatus());assert.deepEqual(ack,["accepted","duplicate"]);
 console.log("PASS paired response dropped, identical command retried; accepted then duplicate");
 await begin(desktop,"RACE");await box(mobile).waitFor();await note(desktop,"Left");await note(mobile,"Right");
 await Promise.all([review(desktop),review(mobile)]);await Promise.allSettled([confirm(desktop),confirm(mobile)]);await checked("RACE");
 await begin(desktop,"DISCONNECT");await box(mobile).waitFor();await note(mobile,"Unsent phone draft");await review(mobile);
 await mobile.close();await note(desktop,"Desktop after disconnect");await review(desktop);await confirm(desktop);await checked("DISCONNECT");
 const again=await phone();await selectSession(again.page);
 await history(again.page).getByText("Desktop after disconnect",{exact:true}).waitFor();
 assert.equal(await again.page.getByText("Unsent phone draft",{exact:true}).count(),0);
 await begin(desktop,"CANCEL");await box(desktop).getByRole("button",{name:/取消答题|Cancel answer/i}).click();
 await confirm(desktop);await checked("CANCEL");await history(desktop).getByText(/用户已取消|Cancelled by user/).waitFor();
 await begin(desktop,"REVOKE");await note(desktop,"Do not accept");await review(desktop);
 await evidence.revoke();await box(desktop).waitFor({state:"hidden"});await checked("REVOKE");
 assert.equal(await history(desktop).getByText("Do not accept",{exact:true}).count(),0);
 await begin(desktop,"LEGACY");await legacyOption(desktop).click();
 // 旧版单选在最后一题选中后自动提交，不要再点击已开始卸载的提交按钮。
 await checked("LEGACY");
 await evidence.disable();await removeFixturePhoneAsset(root);
 const count=modelCalls.length;const fresh=await restart();await selectSession(fresh);await history(fresh).locator("img").first().waitFor();
 await history(fresh).first().screenshot({path:join(root,"cold-review.png")});
 await history(fresh).getByText(/历史图片已不可用|Image no longer available/).first().waitFor();
 assert.equal(await fresh.locator('iframe[title="Review evidence"]').count(),0);
 assert.equal(await box(fresh).count(),0);assert.equal(modelCalls.length,count,"no replayed submission");
 await begin(fresh,"LEGACY_AFTER");await legacyOption(fresh).click();await checked("LEGACY_AFTER");
 const tools=offeredTools[count];assert.ok(tools?.includes("legacy_evidence_question"));assert.ok(!tools.includes("capture_evidence"));
 assert.ok(await history(fresh).count()>=4);
 console.log("PASS legacy still callable after disabling the evidence package");
 console.log("PASS cold answer cards and no second model call; paired Web is not a physical phone");
}
