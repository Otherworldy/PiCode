import { createInterface } from "node:readline";
const read = new Set(["lookup", "get", "changes", "result", "wait"]);
const write = new Set(["create", "submit", "bind", "cancel"]);
const demo={"readState": "plugin.settings.read", "storeObject": "plugin.settings.write", "extract": "app.models.complete", "gitHead": "workspace.git.read", "oldRead": "plugin.settings.read", "oldWrite": "plugin.settings.write", "textOnly": "app.models.complete"};
const send = f => process.stdout.write(JSON.stringify({version:1, ...f})+"\n");
send({type:"ready"});
for await (const line of createInterface({input:process.stdin})) {
  const f = JSON.parse(line);
  if (f.type === "shutdown") break;
  if (f.type === "call") {
    const op = f.action;
    if(op==="fileChanges"){send({type:"hostRead",id:f.id,sequence:1,capability:"workspace.files.read",input:{op:"changes",...f.input?.params}});continue;}
    if(op==="listTasks"){send({type:"hostRead",id:f.id,sequence:1,capability:"workspace.automations.read",input:{view:"list"}});continue;}
    if (op === "ready") { send({type:"result", id:f.id, output:{version:1}}); continue; }
    if(Object.hasOwn(demo,op)){
      const caps=demo[op],p=f.input?.params??{},input=op==="gitHead"?{view:"head"}:op==="readState"?{version:2}:op==="oldRead"?{}:
        op==="storeObject"?{version:2,expectedRevision:p.revision,set:{summary:p.summary}}:op==="oldWrite"?{set:{summary:p.summary}}:
        {...(op==="extract"?{version:2,op:"completeObject",schema:{type:"object",properties:{summary:{type:"string"}},required:["summary"],additionalProperties:false}}:{}),providerId:p.providerId,modelId:p.modelId,prompt:p.prompt};
      send({type:caps.endsWith(".read")?"hostRead":"hostWrite",id:f.id,sequence:1,capability:caps,input});continue;
    }
    const decisions={registerDecision:"register",getDecision:"get",withdrawDecision:"withdraw"};
    if(Object.hasOwn(decisions,op)){
      const reading=op==="getDecision";
      send({type:reading?"hostRead":"hostWrite",id:f.id,sequence:1,capability:"plugin.decisions."+(reading?"read":"write"),input:{...f.input?.params,version:1,op:decisions[op]}});continue;
    }
    if (!read.has(op) && !write.has(op)) { send({type:"result",id:f.id,output:{kind:"error",code:"invalid_request"}}); continue; }
    const params = f.input?.params ?? {};
    send({type:read.has(op)?"hostRead":"hostWrite", id:f.id, sequence:1,
      capability:"session.execution."+(read.has(op)?"read":op),
      input:{...(op==="bind"?{key:params.attemptKey}:params), version:1, op}});
  } else if(f.type === "hostReadResult" || f.type === "hostWriteResult") {
    send({type:"result",id:f.id,output:f.status === "ok"?f.output:{kind:"error",code:f.status}});
  }
}
