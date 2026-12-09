import {createInterface} from "node:readline";
const send=f=>process.stdout.write(JSON.stringify({version:1,...f})+"\n");
send({type:"ready"});
for await(const line of createInterface({input:process.stdin})){
 const f=JSON.parse(line);
 if(f.type==="shutdown")break;
 if(f.type==="call"&&f.action==="index"&&f.input?.reason==="workspaceReady")
   send({type:"hostRead",id:f.id,sequence:1,capability:"workspace.files.read",input:{op:"list",prefix:"docs",recursive:true,limit:32}});
 else if(f.type==="hostReadResult"&&f.status==="ok"&&f.output?.status==="ok")
   send({type:"hostWrite",id:f.id,sequence:2,capability:"plugin.settings.write",input:{set:{indexedDocs:f.output.entries.length}}});
 else if(f.type==="hostWriteResult"||f.type==="hostReadResult"||f.type==="call")send({type:"result",id:f.id,output:{status:f.status??"ignored"}});
}
