import {createInterface} from "node:readline";
const send=f=>process.stdout.write(JSON.stringify(f)+"\n");
const lines=createInterface({input:process.stdin});
for await(const line of lines){
 const f=JSON.parse(line);
 if(f.type==="invoke")send({type:"interaction",request:{version:1,title:"Review evidence",fields:[
   {id:"note",label:"Review note",accepts:["text"]},
   {id:"screen",label:"Observed behavior",accepts:["text","image"]},
 ]}});
 if(f.type==="answer"){
   const answer=f.result;
   if(answer.status==="cancelled"){send({type:"result",text:"Review cancelled."});break;}
   const content=answer.answers.flatMap(a=>[
     ...(a.text?[{type:"text",text:a.text}]:[]),
     ...(a.images??[]).map(i=>({type:"imageRef",fieldId:a.fieldId,ref:i.ref})),
   ]);
   send(content.length?{type:"result",content}:{type:"result",text:"No evidence supplied."});break;
 }
}
