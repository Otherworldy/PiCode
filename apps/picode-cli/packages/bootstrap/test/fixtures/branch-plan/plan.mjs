import {getPluginGui} from "@picode/plugin-sdk";
import {Type} from "typebox";
export default function plan(pi){
  for(const name of ["plan_submit","plan_progress"])pi.registerTool({name,label:name,description:name,parameters:Type.Object({}),execute:async()=>({content:[{type:"text",text:"OK"}],details:{}})});
  const gui=getPluginGui(pi),branch=gui?.branchState,tools=gui?.toolVisibility;
  if(!branch||!tools)return;
  const sync=()=>{
    const row=branch.read("plan",[1]);
    const phase=row.status==="value" && row.value?.phase==="approved"?"approved":row.status==="empty"?"empty":"unavailable";
    tools.set(phase==="approved"?["plan_progress"]:phase==="empty"?["plan_submit"]:[]);
    gui.publishState("plan",{phase});
  };
  branch.onChange(sync);
  pi.on("session_start",sync);
  gui.onCall("approve",async()=>{
    if(gui.getActiveMode()?.modeId!=="plan")throw new Error("No active plan");
    const row=branch.read("plan",[1]);
    if(row.status!=="empty" || branch.put("plan",1,{phase:"approved"},row.branch).status!=="written")throw new Error("Plan has changed");
    await gui.requestModeChange(null);
    sync();
    return {phase:"approved"};
  });
}
