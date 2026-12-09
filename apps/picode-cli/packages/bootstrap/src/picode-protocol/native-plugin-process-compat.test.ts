import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { installLocalPlugin, resetPluginInstallViews } from "@picode/adapters/plugins";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { createDelegateProvider, createSdkSessionFactory, PluginGuiHub } from "@picode/pi-host";

test("the released 0.1.0 process package retains its Pi tools, streams and non-aborting GUI stop", {timeout:30_000}, async (t) => {
  // 旧客户端兼容验收必须加载固定的真实发布件，不能使用开发机上会升级的插件源码。
  const archive = process.env.PICODE_PROCESS_010_ZIP ?? join(
    import.meta.dirname, "../../../../../../../PiCode_Plugins/picode-process/dist/picode-process-0.1.0.zip",
  );
  const root = await mkdtemp(join(tmpdir(), "pi-proc-e2e-"));
  t.after(async () => {
    await resetPluginInstallViews();
    await rm(root, {force:true, recursive:true});
  });
  const {installed:[record]} = await installLocalPlugin({path:archive,storageRoot:join(root,"plugins")});
  assert.equal(record?.name,"picode-process");
  assert.equal(record.version,"0.1.0");
  const procExtPath = join(record.installPath,"extensions","processes.ts");
  const cwd = join(root, "workspace");
  const agentDir = join(root, "agent");
  await Promise.all([mkdir(cwd), mkdir(agentDir)]);

  // 工具表归 Pi 所有：以模型实际收到的声明和真正执行的回执为准，不能读取不存在的会话私有字段。
  const credentials = new InMemoryCredentialStore(), requests: string[][] = [];
  await credentials.modify("offline", async () => ({ type: "api_key", key: "fixture-only" }));
  const modelRuntime = await ModelRuntime.create({credentials,modelsPath:null,allowModelNetwork:false});
  const model = createDelegateProvider({ provider:"offline", modelId:"legacy-process", stream:async function* ({tools}) {
    requests.push((tools??[]).map(tool=>(tool as {name:string}).name));
    if (requests.length === 1) {
      const command = `"${process.execPath}" -e "console.log('proc-ready'); setTimeout(() => {}, 10000);"`;
      yield {type:"tool_call",id:"tc-1",name:"process_start",arguments:{command,name:"ticker",cwd}};
    } else {
      yield {type:"text",text:"Local fixture completed"};
    }
    yield {type:"done"};
  }});
  modelRuntime.registerNativeProvider(model.provider);await modelRuntime.refresh({allowNetwork:false});
  const hub = new PluginGuiHub();
  const factory = createSdkSessionFactory({
    agentDir,modelRuntime,
    capabilities: {
      listSubagents: async () => [],
      nativePluginPiExtensions: async ({ sessionId, workspaceIdentity }) => {
        const wKey = workspaceIdentity?.trim() || cwd;
        const minted = hub.mintSessionHandle({
          pluginId: record.id,
          workspaceKey: wKey,
          sessionId,
        });
        return {
          entries: [{ pluginId: record.id, entryPath: procExtPath, gui: minted.handle }],
          dispose: minted.dispose,
        };
      },
    },
  });

  const session = await factory({
    sessionId: "sess-proc",
    cwd,
    workspacePath: cwd,
    workspaceIdentity: cwd,
    sessionFile: join(root, "session.jsonl"),
    loadExtensions: true,
    omitHostExtensions: false,
  });

  try {
    // 验证初始状态已发布到胶囊与底部栏
    const initialCapsule = hub.readSurfaceSnapshot({
      pluginId: record.id,
      surfaceId: "capsule",
      workspaceKey: cwd,
      sessionId: "sess-proc",
    });
    assert.equal((initialCapsule.state as { runningCount?: number }).runningCount, 0);

    let toolResult: string | undefined;
    const stopListening = session.subscribe(event => {
      if(event.type==="tool_execution_end" && event.toolName==="process_start") toolResult=JSON.stringify(event.result);
    });
    try {
      await session.setModel?.("offline","legacy-process");
      await session.prompt("Run the local test fixture"); await session.waitTurn?.();
      for(const name of ["process_start","process_list","process_output","process_stop"]) {
        assert.ok(requests[0]?.includes(name),`the model must receive the registered tool: ${name}`);
      }
      assert.match(toolResult ?? "", /Started background process proc_1/);
    } finally { stopListening(); }

    // 轮询等待标准输出流分片到达 PluginGuiHub
    const deadline = Date.now() + 4000;
    let streamText = "";
    while (Date.now() < deadline) {
      const snap = hub.readSurfaceSnapshot({
        pluginId: record.id,
        surfaceId: "process-logs",
        workspaceKey: cwd,
        sessionId: "sess-proc",
      });
      streamText = snap.streams.find((s) => s.streamId === "proc-proc_1")?.text ?? "";
      if (streamText.includes("proc-ready")) break;
      await new Promise((r) => setTimeout(r, 30));
    }
    assert.match(streamText, /proc-ready/);

    // 通过统一 GUI Bridge call 停止指定进程（不中止当前会话）
    const stopRes = await hub.dispatchCall({
      pluginId: record.id,
      method: "stop",
      workspaceKey: cwd,
      sessionId: "sess-proc",
      params: { id: "proc_1" },
    });
    assert.equal(stopRes?.outcome, "ok");

    const afterCapsule = hub.readSurfaceSnapshot({
      pluginId: record.id,
      surfaceId: "capsule",
      workspaceKey: cwd,
      sessionId: "sess-proc",
    });
    assert.equal((afterCapsule.state as { runningCount?: number }).runningCount, 0);
  } finally {
    // 断言提前失败也要让夹具停止自己启动的进程，不触碰测试以外的进程。
    await hub.dispatchCall({ pluginId:record.id, method:"stop", workspaceKey:cwd, sessionId:"sess-proc", params:{id:"proc_1"} }).catch(() => {});
    await session.dispose();
    hub.dispose();
  }
});
