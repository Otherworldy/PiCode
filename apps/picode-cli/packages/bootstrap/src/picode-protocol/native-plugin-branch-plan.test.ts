import assert from "node:assert/strict";
import { mkdir,mkdtemp,rm,writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import {join} from "node:path";
import test from "node:test";
import {fileURLToPath} from "node:url";
import {InMemoryCredentialStore} from "@earendil-works/pi-ai";
import {ModelRuntime} from "@earendil-works/pi-coding-agent";
import {installLocalPlugin,resetPluginInstallViews} from "@picode/adapters/plugins";
import {createSdkSessionFactory,HostSessionRegistry,createDelegateProvider} from "@picode/pi-host";
import {createPiCapabilityPorts} from "./pi-capabilities.js";
import {ZCodeProtocolAgentServer} from "./server.js";
import type {ZCodeProtocolAgentServerContext} from "./server-types.js";
import {createProtocolNativePluginGui} from "./native-plugin-gui.js";

test("an installed plan keeps only its progress tool after approval and clears its panel when rewound", {timeout:30000},async t=>{
  const root=await mkdtemp(join(tmpdir(),"picode-branch-plan-")),workspacePath=join(root,"work"),home=join(root,"home");
  const env={HOME:home,USERPROFILE:home,ZCODE_DESKTOP_HOME_DIR:home,PI_CODING_AGENT_DIR:join(root,"agent"), ZCODE_STORAGE_DIR:join(root,"store")};
  const old=Object.keys(env).map(k=>[k,process.env[k]] as const);Object.assign(process.env,env);
  t.after(async()=>{await resetPluginInstallViews();for(const [k,v] of old){if(v===undefined)delete process.env[k];else process.env[k]=v;}await rm(root,{recursive:true,force:true});});
  await Promise.all([home,env.PI_CODING_AGENT_DIR,join(workspacePath,".PiCode")].map(d=>mkdir(d,{recursive:true})));
  const source=fileURLToPath(new URL("../../test/fixtures/branch-plan/",import.meta.url));
  const {installed:[record]}=await installLocalPlugin({path:source,storageRoot:join(env.ZCODE_STORAGE_DIR,"cli","plugins")});
  assert.ok(record);const pluginId=record.id;
  await writeFile(join(workspacePath,".PiCode","config.json"),JSON.stringify({plugins:{enabledPlugins:{[pluginId]:true}}}));
  const protocol=new ZCodeProtocolAgentServer({cwd:workspacePath,env});
  const context=Reflect.get(protocol,"context") as ZCodeProtocolAgentServerContext;
  const capabilities=createPiCapabilityPorts(()=>context),hub=context.pluginGuiHub!;
  const gui=createProtocolNativePluginGui({getRuntime:()=>context.nativePluginRuntime,getHub:()=>hub});
  const credentials=new InMemoryCredentialStore(),requests:string[][]=[];
  await credentials.modify("offline",async()=>({type:"api_key",key:"offline-test-only"}));
  const modelRuntime=await ModelRuntime.create({credentials,modelsPath:null,allowModelNetwork:false});
  const model=createDelegateProvider({provider:"offline",modelId:"plan-test",stream:async function*({tools}){
    requests.push((tools??[]).map(t=>(t as {name:string}).name));yield {type:"text",text:"OK"};yield {type:"done"};
  }});modelRuntime.registerNativeProvider(model.provider);await modelRuntime.refresh({allowNetwork:false});
  const registry=new HostSessionRegistry({storageRoot:join(root,"meta"),nativeSessionsRoot:join(root,"sessions"),
    createSession:createSdkSessionFactory({modelRuntime,capabilities,agentDir:env.PI_CODING_AGENT_DIR}),capabilities,pluginGuiHub:hub,
    readTitleSummarySettings:async()=>({enabled:false})});
  try {
    const hosted=await registry.create({workspacePath}), sessionId=hosted.sessionId;
    try{
      const target={workspaceKey:workspacePath,pluginId,sessionId,surfaceId:"plan"};
      const panel=()=>hub.readSurfaceSnapshot(target).state;
      const send=async(text:string)=>{await hosted.bridge.admitSend({text,clientId:"fixture",commandId:text,delivery:"startNow",streaming:false,modelSelection:{providerId:"offline",modelId:"plan-test"}});await hosted.waitTurn();};
      await hosted.setPluginSessionMode({pluginId,modeId:"plan"});
      await send("before-approval");
      assert.ok(requests.at(-1)?.includes("plan_submit"));assert.equal(requests.at(-1)?.includes("plan_progress"),false);
      const before=hosted.readSessionTree().find(e=>e.role==="user")!;assert.ok(before);
      context.nativePluginRuntime!.clientAttachments.attachClient({attachmentId:"desktop#"+workspacePath,workspaceKey:workspacePath,connectionGeneration:1,kind:"desktop",profile:"desktop-continuous"});
      const directory=await gui.request({attachmentId:"desktop",clientKind:"desktop",connectionGeneration:1,workspace:{workspacePath,workspaceKey:workspacePath},operation:{kind:"listContributions",workspace:{workspacePath},sessionId,slot:"workspace.sidePane.tab"}});
      assert.equal(directory.status,"ok");assert.equal(directory.result.status,"contributions");assert.ok(directory.result.contributions.some(c=>c.pluginId===pluginId&&c.surfaceId==="plan"));
      const result=await gui.request({attachmentId:"desktop",clientKind:"desktop",connectionGeneration:1,workspace:{workspacePath,workspaceKey:workspacePath},
        operation:{kind:"call",workspace:{workspacePath},pluginId,sessionId,commandId:"user-approve",method:"approve",frozenContext:{surfaceId:"plan"}}});
      assert.equal(result.status,"ok");assert.equal(result.result.status,"called");assert.equal(result.result.outcome,"ok",JSON.stringify(result));
      assert.deepEqual(panel(),{phase:"approved"});assert.equal(hosted.getPluginSessionMode(),null);
      await send("after-approval");
      assert.equal(requests.at(-1)?.includes("plan_submit"),false);assert.ok(requests.at(-1)?.includes("plan_progress"));
      await hosted.navigateTree(before.id);assert.deepEqual(panel(),{phase:"empty"});assert.equal(hosted.getPluginSessionMode(),null);
    }finally{await hosted.dispose();}
  }finally{gui.dispose();await protocol.shutdown();protocol.disposeProjections();}
});
