import {connectPage,PLUGIN_TOOL_INTERACTION_RESPOND} from "@picode/plugin-sdk/page";
const status=document.querySelector("#status");
const page=await connectPage();
const cap=await page.queryApi({kind:"capability",id:PLUGIN_TOOL_INTERACTION_RESPOND,versions:[1]});
if(cap.status!=="gesture_required")status.textContent="This page has no active response target.";
else{
 const d=await page.interaction.read();
 if(d.kind==="draft")for(const field of d.request.fields){
   const label=document.createElement("label"), input=document.createElement("textarea");
   label.textContent=field.label;input.value=d.fields.find(f=>f.fieldId===field.id)?.text??"";
   input.oninput=()=>page.interaction.setField({fieldId:field.id,text:input.value}).catch(()=>{status.textContent="This draft is no longer editable.";});
   label.append(input);document.querySelector("#fields").append(label);
 }
}
