import assert from "node:assert/strict";
import {readFile,writeFile,mkdir} from "node:fs/promises";
import {join} from "node:path";
import {computePluginInstallDigest,grantPluginCapabilities,revokePluginCapabilities,installLocalPlugin,resolvePluginInstallIdentity} from "@picode/adapters/plugins";
import {ZCODE_OFFICIAL_PLUGIN_MARKETPLACE} from "@picode/contracts";
import {packEvidenceZip} from "./pack-field-evidence.mjs";

export async function stageEvidence({root,storageRoot,workspacePath}){
 const zip=join(root,"field-evidence.zip");await packEvidenceZip(zip);
 const legacy=join(root,"legacy");await mkdir(join(legacy,".picode-plugin"),{recursive:true});
 await writeFile(join(legacy,".picode-plugin/plugin.json"),JSON.stringify({name:"legacy-evidence",version:"1.0.0",contributions:{schemaVersion:1,entries:[{kind:"ask",version:2,id:"clarify",entry:"ask.mjs",tool:{name:"legacy_evidence_question",description:"Simple question",inputSchema:{type:"object",properties:{}}}}]}}));
 await writeFile(join(legacy,"ask.mjs"),`import {createInterface} from "node:readline";const send=f=>process.stdout.write(JSON.stringify(f)+"\\n");
 for await(const l of createInterface({input:process.stdin})){const f=JSON.parse(l);if(f.type==="invoke")send({type:"ask",questions:[{question:"Which legacy option?",options:[{label:"Alpha"},{label:"Beta"}]}]});if(f.type==="answer"){send({type:"result",text:"Legacy answered"});break;}}`);
 const config=join(workspacePath,".PiCode","config.json"),data=JSON.parse(await readFile(config,"utf8"));
 let evidenceId;
 for(const path of [zip,legacy]){
   const {installed:[record]}=await installLocalPlugin({path,storageRoot});assert.ok(record);
   await grantPluginCapabilities({storageRoot,target:{record,rootPath:record.installPath,officialMarketplace:ZCODE_OFFICIAL_PLUGIN_MARKETPLACE},
     ...(path===zip?{ui:{workspaceKey:workspacePath,capabilities:["respond","images"].map(n=>({id:"session.toolInteraction."+n,scope:"session",version:1})),expectedInstallDigest:computePluginInstallDigest(record.installPath),expectedInstallIdentity:resolvePluginInstallIdentity(record)}}:{capabilities:["ask"]})});
   data.plugins.enabledPlugins[record.id]=true;
   if(path===zip)evidenceId=record.id;
 }
 await writeFile(config,JSON.stringify(data));
 return {
   revoke:()=>revokePluginCapabilities({storageRoot,pluginId:evidenceId,workspaceKey:workspacePath,uiCapabilityIds:["session.toolInteraction.respond"]}),
   disable:async()=>{const current=JSON.parse(await readFile(config,"utf8"));current.plugins.enabledPlugins[evidenceId]=false;await writeFile(config,JSON.stringify(current));},
 };
}
