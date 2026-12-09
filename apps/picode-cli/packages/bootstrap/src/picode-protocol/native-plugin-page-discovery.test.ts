import assert from "node:assert/strict";
import { createWriteStream } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import test from "node:test";
import yazl from "yazl";
import {
  computePluginInstallDigest,
  grantPluginCapabilities,
  installLocalPlugin,
  resetPluginInstallViews,
  resolvePluginInstallIdentity,
  revokePluginCapabilities,
} from "@picode/adapters/plugins";
import { ZCODE_OFFICIAL_PLUGIN_MARKETPLACE } from "@picode/contracts";
import { ExtensionUiHost,PluginGuiHub } from "@picode/pi-host";
import { buildRemoteWorkspaceIdentity } from "@picode/shared";
import { createProtocolNativePluginAttachment } from "./native-plugin-attachment.js";
import { createProtocolNativePluginGui } from "./native-plugin-gui.js";
import { createProtocolNativePluginPage } from "./native-plugin-page.js";
import {
  NativePluginRuntimeAuthority,
  resolveHostPluginStorageRoot,
} from "./native-plugin-runtime-authority.js";

const git = "workspace.git.read";
const absent = "workspace.automations.read";
const workspaceGrant = (id: string) => ({ id, scope: "workspace" as const, version: 1 });

test(
  "an installed page discovers only its own connected runner actions on this attachment",
  { timeout: 30000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "picode-query-actions-"));
    const workspacePath = join(root, "workspace");
    const config = join(workspacePath, ".PiCode");
    const home = join(root, "home");
    const env = {
      HOME: home,
      USERPROFILE: home,
      PI_CODING_AGENT_DIR: join(root, "agent"),
      ZCODE_DESKTOP_HOME_DIR: home,
      ZCODE_STORAGE_DIR: join(root, "store"),
    };
    const storageRoot = resolveHostPluginStorageRoot({ env, workingDirectory: workspacePath });
    t.after(async () => {
      await resetPluginInstallViews();
      await rm(root, { force: true, recursive: true });
    });
    await Promise.all(
      [config, home, storageRoot, env.PI_CODING_AGENT_DIR].map((p) =>
        mkdir(p, { recursive: true }),
      ),
    );
    const zip = new yazl.ZipFile();
    const archive = join(root, "observer.zip");
    const output = pipeline(zip.outputStream, createWriteStream(archive));
    const surface = {
      id: "review",
      kind: "ui",
      version: 1,
      slot: "workspace.sidePane.tab",
      scope: "workspace",
      renderer: "page",
      page: { entry: "ui/index.html" },
      runner: "runner.mjs",
      capabilities: [git, absent],
      actions: [
        { id: "warm", title: "Warm", access: "read" },
        { id: "inspectGit", title: "Git", access: "read", requires: [git] },
        { id: "inspectJobs", title: "Automations", access: "read", requires: [absent] },
      ],
    };
    const gesture = {
      ...surface,
      id: "gesture-review",
      actions: [surface.actions[0], { ...surface.actions[1], gesture: true }],
    };
    const gated = {
      ...surface,
      id: "gated-review",
      capabilities: [git, "workspace.files.read"],
      actions: [
        surface.actions[0],
        { ...surface.actions[1], requires: [git, "workspace.files.read"] },
      ],
    };
    const manifest = {
      name: "observer",
      version: "1.0.0",
      contributions: { schemaVersion: 1, entries: [surface, gesture, gated,
        {kind:"toolInteraction", id:"capture", version:1, registeredTool:"evidence", surfaceId:"answer"},
        {kind:"ui", id:"answer", version:1, scope:"session", slot:"session.interaction", renderer:"page",
          page:{entry:"ui/index.html"},capabilities:["session.toolInteraction.respond","session.toolInteraction.images"]},
      ] },
    };
    zip.addBuffer(Buffer.from(JSON.stringify(manifest)), ".picode-plugin/plugin.json");
    zip.addBuffer(Buffer.from("<!doctype html><title>Review</title>"), "ui/index.html");
    zip.addBuffer(
      Buffer.from(`
    import {createInterface} from "node:readline";
    const send = f => process.stdout.write(JSON.stringify({version:1,...f})+"\\n");
    send({type:"ready"});
    for await (const line of createInterface({input:process.stdin})) {
      const f = JSON.parse(line);
      if(f.type==="shutdown") break;
      if(f.type==="call" && f.action==="warm") send({type:"result",id:f.id,output:"ready"});
      if(f.type==="call" && f.action==="inspectGit") send({type:"hostRead",id:f.id,sequence:1,capability:"workspace.git.read",input:{view:"status"}});
      if(f.type==="hostReadResult") send({type:"result",id:f.id,output:f.status});
    }
  `),
      "runner.mjs",
    );
    zip.end();
    await output;
    const {
      installed: [record],
    } = await installLocalPlugin({ path: archive, storageRoot });
    assert.ok(record);
    const pluginId = record.id;
    await writeFile(
      join(config, "config.json"),
      JSON.stringify({ plugins: { enabledPlugins: { [pluginId]: true } } }),
    );
    await grantPluginCapabilities({
      storageRoot,
      target: {
        officialMarketplace: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
        record,
        rootPath: record.installPath,
      },
      ui: {
        capabilities: [...[git, absent].map(workspaceGrant),...["respond","images"].map(n=>({id:"session.toolInteraction."+n,scope:"session" as const,version:1}))],
        expectedInstallDigest: computePluginInstallDigest(record.installPath),
        expectedInstallIdentity: resolvePluginInstallIdentity(record),
        workspaceKey: workspacePath,
      },
    });
    const runtime = new NativePluginRuntimeAuthority({ env, storageRoot });
    const hub = new PluginGuiHub();
    const readGit = t.mock.fn(async () => ({ view: "status", clean: true }));
    const gui = createProtocolNativePluginGui({
      getRuntime: () => runtime,
      getHub: () => hub,
      runnerPorts: { readWorkspaceGit: readGit },
    });
    const calls=new ExtensionUiHost(undefined,{workspaceKey:workspacePath,sessionId:"evidence-session"}).toolInteractions;
    const pages = createProtocolNativePluginPage(() => runtime, {
      interactions:{calls:(key,id)=>key===workspacePath&&id==="evidence-session"?calls:undefined,save:async()=>assert.fail("No media written by capability discovery")},
      inspectRunnerAction: gui.inspectRunnerAction,
    });
    const attachments = createProtocolNativePluginAttachment(() => runtime);
    try {
      const workspace = { workspacePath, workspaceKey: workspacePath };
      const remote = {
        ...workspace,
        workspaceIdentity: buildRemoteWorkspaceIdentity(workspacePath, {
          kind: "ssh",
          host: "fixture.example",
          username: "fixture",
        }),
      };
      const attach = (clientKind: "desktop" | "mobile", scope = workspace) =>
        attachments.request({
          action: "attach",
          attachmentId: clientKind,
          clientKind,
          connectionGeneration: 1,
          workspace: scope,
        });
      assert.deepEqual(await attach("desktop", remote), {
        status: "error",
        code: "unsupported-scope",
      });
      await runtime.prepare(workspace);
      for (const kind of ["desktop", "mobile"] as const)
        assert.equal((await attach(kind)).status, "ok");
      const page = async (
        kind: "desktop" | "mobile",
        sessionId?: string,
        contributionId = "review",
      ) => {
        const identity = {
          workspace: { workspacePath },
          connectionAttachmentId: kind,
          connectionGeneration: 1,
        };
        const opened = await pages.request({
          ...identity,
          kind: "open",
          pluginId,
          contributionId,
          ...(sessionId ? { sessionId } : {}),
        });
        assert.equal(opened.status, "opened", JSON.stringify(opened));
        return (id: string) =>
          pages.queryApi({
            ...identity,
            kind: "queryApi",
            instanceId: opened.instance.instanceId,
            query: { kind: "capability", id, versions: [1] },
          });
      };
      const desktop = await page("desktop"),
        mobile = await page("mobile");
      for (const kind of ["desktop", "mobile"] as const) {
        const requester = { workspace, clientKind:kind, attachmentId:kind, connectionGeneration:1 };
        const list = await gui.request({...requester, operation:{kind:"listContributions",workspace:{workspacePath}}});
        assert.equal(list.status,"ok"); assert.equal(list.result.status,"contributions");
        assert.ok(!list.result.contributions.some(c=>c.contributionId==="answer"));
        const open = await gui.request({...requester, operation:{kind:"openSurface",workspace:{workspacePath},pluginId,surfaceId:"answer"}});
        assert.equal(open.status,"error"); assert.equal(open.code,"plugin_gui_unknown_surface");
        const direct = await pages.request({kind:"open",workspace:{workspacePath},connectionAttachmentId:kind,
          connectionGeneration:1,contributionId:"answer",pluginId,sessionId:"not-a-calling-tool"});
        assert.equal(direct.status,"error"); assert.equal(direct.code,"plugin_page_instance_unsupported");
        const query = kind==="desktop" ? desktop : mobile;
        assert.deepEqual(query("session.toolInteraction.respond").availability,{status:"unknown"});
      }
      const closeLease=runtime.openSessionScope({...workspace,sessionId:"evidence-session"});
      let visual=true;const scope={workspaceKey:workspacePath,sessionId:"evidence-session",pluginId,surfaceId:"answer",generation:runtime.assemblyId(pluginId,workspacePath)!};
      const owner=calls.bind({...scope,toolCallId:"model-call",toolName:"evidence",authorize:()=>"available",allowsImages:()=>visual,record:async()=>{}},()=>{});
      const waiting=owner.handle.request({version:1,title:"Collect",fields:[{id:"proof",label:"Evidence",accepts:["text","image"]}]});
      const id=calls.pending()[0]!.interactionId;
      const forms=[];
      for(const kind of ["desktop","mobile"]){
        const identity={workspace:{workspacePath},connectionAttachmentId:kind,connectionGeneration:1};
        const opened=await pages.request({...identity,kind:"open",pluginId,contributionId:"answer",slot:"session.interaction",sessionId:scope.sessionId,interactionId:id});
        assert.equal(opened.status,"opened",JSON.stringify(opened));forms.push(opened.instance.instanceId);
        const query=(name:string,versions=[1])=>pages.queryApi({...identity,kind:"queryApi",instanceId:opened.instance.instanceId,query:{kind:"capability",id:"session.toolInteraction."+name,versions}});
        assert.deepEqual(query("respond").availability,{status:"gesture_required",version:1});
        assert.deepEqual(query("images",[2]).availability,{status:"unsupported_version"});
        visual=false;assert.deepEqual(query("images").availability,{status:"unsupported_route",version:1});visual=true;
        assert.deepEqual(query("images").availability,{status:"gesture_required",version:1});
        const r=await pages.request({...identity,kind:"interactionPage",instanceId:opened.instance.instanceId,intent:{op:"read"}});
        assert.equal(r.status,"interactionPage");assert.equal(r.reply.kind,"declaration");
      }
      assert.notEqual(forms[0],forms[1]);
      const proof=await pages.request({workspace:{workspacePath},connectionAttachmentId:"desktop",connectionGeneration:1,kind:"interactionPage",instanceId:forms[0],intent:{op:"review",submissionKey:"s1",answer:{status:"cancelled"}}});
      assert.equal(proof.status,"interactionPage");assert.equal(proof.reply.kind,"offer");
      await calls.settle(id,proof.reply.proof);assert.deepEqual(await waiting,{status:"cancelled"});owner.close();closeLease?.();
      let n = 0;
      const call = async (
        kind: "desktop" | "mobile",
        method: string,
        sessionId?: string,
        surfaceId = "review",
      ) => {
        const result = await gui.request({
          clientKind: kind,
          attachmentId: kind,
          connectionGeneration: 1,
          workspace,
          operation: {
            kind: "call",
            pluginId,
            workspace: { workspacePath },
            method,
            ...(sessionId ? { sessionId } : {}),
            commandId: "call-" + ++n,
            frozenContext: { surfaceId },
          },
        });
        assert.equal(result.status, "ok");
        assert.equal(result.result.status, "called");
        return result.result;
      };
      const answer = (status: string) => ({
        status: "apiAvailability",
        availability: { status, version: 1 },
      });
      const issue = t.mock.method(runtime, "issueBinding");
      const prepare = t.mock.method(runtime, "prepare");
      assert.notDeepEqual(desktop(git), answer("available")); // An unopened runner is not evidence.
      assert.equal(issue.mock.callCount(), 0);
      assert.equal(prepare.mock.callCount(), 0);
      assert.equal((await call("desktop", "warm")).outcome, "ok");
      const minted = issue.mock.callCount();
      assert.deepEqual(desktop(git), answer("available"));
      assert.deepEqual(desktop(absent), answer("unsupported_route"));
      assert.notDeepEqual(mobile(git), answer("available"));
      assert.equal(issue.mock.callCount(), minted);
      assert.equal(readGit.mock.callCount(), 0);
      assert.equal((await call("mobile", "warm")).outcome, "ok");
      assert.deepEqual(mobile(git), answer("available"));
      assert.deepEqual(desktop(git), answer("available"));
      // 现行普通调用优先使用 Extension 的同名回调；只有实际命中 runner 的方法才是发现证据。
      const shadow = hub.mintWorkspaceHandle({
        pluginId,
        workspaceKey: workspacePath,
        scope: "workspace",
      });
      shadow.handle.onCall("inspectGit", () => "extension");
      assert.deepEqual(desktop(git), answer("unsupported_route"));
      assert.equal((await call("desktop", "inspectGit")).data, "extension");
      assert.equal(readGit.mock.callCount(), 0);
      shadow.dispose();
      const gesturePage = await page("desktop", undefined, "gesture-review");
      const gatedPage = await page("desktop", undefined, "gated-review");
      assert.notDeepEqual(gesturePage(git), answer("available"));
      assert.equal((await call("desktop", "warm", undefined, "gesture-review")).outcome, "ok");
      assert.equal((await call("desktop", "warm", undefined, "gated-review")).outcome, "ok");
      assert.deepEqual(gesturePage(git), answer("gesture_required"));
      assert.deepEqual(gatedPage(git), answer("not_granted"));
      const sessionShadow = hub.mintSessionHandle({
        pluginId,
        workspaceKey: workspacePath,
        sessionId: "chat",
      });
      sessionShadow.handle.onCall("inspectGit", () => "chat extension");
      const chat = await page("desktop", "chat");
      const projected = chat(git);
      assert.deepEqual(projected, answer("unsupported_route"));
      assert.deepEqual(desktop(git), answer("available"));
      assert.equal(readGit.mock.callCount(), 0);
      const dispatched = await call("desktop", "inspectGit", "chat");
      assert.equal(dispatched.data, "chat extension");
      assert.equal(readGit.mock.callCount(), 0);
      sessionShadow.dispose();
      assert.deepEqual(desktop(git), answer("available"));
      assert.equal((await call("desktop", "inspectGit")).data, "ok");
      assert.equal(readGit.mock.callCount(), 1);
      await revokePluginCapabilities({
        pluginId,
        storageRoot,
        uiCapabilityIds: [git],
        workspaceKey: workspacePath,
      });
      await runtime.revalidateRevokedGrants(pluginId, storageRoot);
      assert.notDeepEqual(desktop(git), answer("available"));
      assert.equal((await call("desktop", "inspectGit")).outcome, "rejected");
      assert.equal(readGit.mock.callCount(), 1);
    } finally {
      await pages.dispose();
      await runtime.dispose();
      gui.dispose();
      hub.dispose();
    }
  },
);
