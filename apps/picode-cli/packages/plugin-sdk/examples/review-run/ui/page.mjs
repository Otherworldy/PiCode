import {connectPage} from "@picode/plugin-sdk/page";
const field = id => document.getElementById(id);
function key() {
  const time = Date.now().toString(16).padStart(12,"0");
  const hex = Array.from(crypto.getRandomValues(new Uint8Array(10)), b=>b.toString(16).padStart(2,"0")).join("");
  return time.slice(0,8)+"-"+time.slice(8)+"-7"+hex.slice(0,3)+"-"+(8+(parseInt(hex[3],16)%4)).toString(16)+hex.slice(4,7)+"-"+hex.slice(7,19);
}
async function main() {
  const page = await connectPage();
  const message=field("message");
  const show=r=>(field("response").textContent=JSON.stringify(r));
  async function useResource(selection,cap,op,use){
    const q=await page.queryApi({kind:"capability",id:cap,versions:[1]});
    if(q.status!=="gesture_required")return {kind:q.status};
    const ref=await page.issueResource(selection);if(ref.kind!=="reference")return ref;
    return page[op]({resourceRef:ref.resourceRef,...use});
  }
  if(message){
    for (const kind of ["message","session"]) field(kind).onclick=()=>useResource({kind},"navigation.open","openResource",{}).then(show,e=>show({kind:e.code}));
    field("response").textContent="Ready";return;
  }
  await page.call("ready");
  let cursor;
  field("observe").onclick=async()=>{
    field("observe").disabled=true;
    try {
      const q=await page.queryApi({kind:"event",id:"workspace.files.changed",versions:[1]});
      if(q.status!=="available"){show({kind:q.status});return;}
      const r=await page.call("fileChanges",cursor?{cursor}:{});
      cursor=r.cursor;show(r);
    } catch(e){show({kind:"error",code:e.code??"disconnected"});}
    finally{field("observe").disabled=false;}
  };
  field("manualKey").value=key();
  field("diff").onclick=()=>useResource({kind:"diff",path:"docs/notes.txt",staged:false},"navigation.open","openResource",{}).then(show,e=>show({kind:e.code}));
  field("locate").onclick=()=>useResource({kind:"file",path:"docs/notes.txt"},"navigation.open","openResource",{startLine:2,endLine:3}).then(show,e=>show({kind:e.code}));
  field("listTasks").onclick=async()=>{const r=await page.call("listTasks");const items=r.view?.items??r.items??[];field("tasks").replaceChildren(...items.map(t=>new Option(t.title,t.automationId)));show({kind:"list",count:items.length});};
  for(const op of ["runTask","lookupTask"])field(op).onclick=()=>useResource({kind:"automation",automationId:field("tasks").value},"workspace.automations.runNow",op==="lookupTask"?"lookupAutomation":"openResource",{actionKey:field("manualKey").value}).then(show,e=>show({kind:e.code}));
  field("createKey").value=key(); field("key").value=key();
  field("newKey").onclick=()=>{field("key").value=key();};
  const fields={create:{key:"createKey"},submit:{sessionRef:"sessionRef",key:"key",text:"text"},lookup:{sessionRef:"sessionRef",key:"key"},get:{executionRef:"executionRef"},result:{resultRef:"resultRef"},cancel:{executionRef:"executionRef"}};
  for(const [op,source] of Object.entries(fields)) field(op).onclick=async()=>{
    const input=Object.fromEntries(Object.entries(source).map(([k,id])=>[k,field(id).value]));
    field(op).disabled=true;
    try {
      const r=await page.call(op,input);
      if(r.kind==="session")field("sessionRef").value=r.sessionRef;
      if(r.kind==="snapshot"){
        field("executionRef").value=r.snapshot.executionRef;
        field("resultRef").value=r.snapshot.resultRef??"";
      }
      field("response").textContent=JSON.stringify(r);
    }catch(e){field("response").textContent=JSON.stringify({kind:"error",code:e.code??"disconnected"});}
    finally{field(op).disabled=false;}
  };
  for(const op of ["registerDecision","getDecision","withdrawDecision"])field(op).onclick=async()=>{
    const version=field("version").value, decisionRef=field("decisionRef").value;
    const input=op==="registerDecision"?{businessKey:"design-review",contentVersion:version,summary:"Review proposal "+version,options:[{id:"approve",label:"Approve design"},{id:"revise",label:"Request changes"}],...(decisionRef?{replaces:decisionRef}:{})}:op==="getDecision"?{decisionRef}:{decisionRef,contentVersion:version};
    field(op).disabled=true;
    try {const r=await page.call(op,input);if(r.kind==="decision")field("decisionRef").value=r.item.decisionRef;field("response").textContent=JSON.stringify(r);}
    catch(e){field("response").textContent=JSON.stringify({kind:"error",code:e.code??"disconnected"});}
    finally{field(op).disabled=false;}
  };
  const demo={"readState": "plugin.settings.read", "storeObject": "plugin.settings.write", "extract": "app.models.complete", "gitHead": "workspace.git.read", "oldRead": "plugin.settings.read", "oldWrite": "plugin.settings.write", "textOnly": "app.models.complete"};
  for(const [op,cap] of Object.entries(demo))field(op).onclick=async()=>{
    field(op).disabled=true;
    try{
      if(!["oldRead","oldWrite","textOnly"].includes(op)){
        const avail=await page.queryApi({kind:"capability",id:cap,versions:[2]});
        if(!["available","gesture_required"].includes(avail.status))throw Object.assign(Error("Not supported"),{code:avail.status});
      }
      const result=await page.call(op,{providerId:field("provider").value,modelId:field("model").value,prompt:field("prompt").value,summary:field("summary").value,revision:field("revision").value});
      if(result.revision)field("revision").value=result.revision;
      if(result.object)field("summary").value=result.object.summary;
      field("response").textContent=JSON.stringify({kind:"demo",result});
    }catch(e){field("response").textContent=JSON.stringify({kind:"error",code:e.code??"disconnected"});}finally{field(op).disabled=false;}
  };
  field("response").textContent="Ready";
  window.addEventListener("pagehide",()=>page.dispose(),{once:true});
}
main().catch(e=>{field("response").textContent=String(e);});
