import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { resetPluginInstallViews, revokePluginCapabilities } from "@picode/adapters/plugins";
import { getPluginUiCapability } from "@picode/contracts";
import { PluginGuiHub } from "@picode/pi-host";
import { buildRemoteWorkspaceIdentity } from "@picode/shared";
import { createProtocolNativePluginAttachment } from "../src/picode-protocol/native-plugin-attachment.ts";
import { createProtocolNativePluginGui } from "../src/picode-protocol/native-plugin-gui.ts";
import { createProtocolNativePluginPage } from "../src/picode-protocol/native-plugin-page.ts";
import { NativePluginRuntimeAuthority } from "../src/picode-protocol/native-plugin-runtime-authority.ts";

// Called after Electron exits. Reuse the installed record and grants, not a freshly staged plugin.
export async function verifyPublicApiBoundaries({ root, storageRoot, workspacePath, env, pluginId }) {
  const digest = createHash("sha256").update(await readFile(join(root, "review-run.zip"))).digest("hex");
  const runtime = new NativePluginRuntimeAuthority({ env, storageRoot });
  const hub = new PluginGuiHub();
  const gui = createProtocolNativePluginGui({getRuntime: () => runtime, getHub: () => hub});
  let navigationEnabled = true;
  const nav = "navigation.open";
  const pages = createProtocolNativePluginPage(() => runtime, {
    capabilitySupported: id => (id !== nav || navigationEnabled) && getPluginUiCapability(id)?.supported === true,
    resourcePorts: () => ({}),
  });
  try {
    const attachments = createProtocolNativePluginAttachment(() => runtime);
    const ws = {workspacePath, workspaceKey: workspacePath};
    const principal = {attachmentId:"boundary", clientKind:"desktop", connectionGeneration:1};
    const attach = workspace => attachments.request({...principal, action:"attach", workspace});
    const ref = {workspacePath};
    const remote = { ...ref, workspaceIdentity: buildRemoteWorkspaceIdentity(workspacePath, {kind:"ssh",host:"fixture.invalid",username:"fixture"}) };
    assert.deepEqual(await attach({...remote, workspaceKey:remote.workspaceIdentity}), {status:"error",code:"unsupported-scope"});
    assert.equal((await attach(ws)).status,"ok");
    const listing = await gui.request({...principal,workspace:ws,operation:{kind:"listPublicContributions",workspace:ref}});
    assert.equal(listing.status,"ok"); assert.equal(listing.result.status,"contributions");
    assert.ok(listing.result.contributions.some(x=>x.pluginId===pluginId && x.contributionId==="review"));
    assert.ok(listing.result.contributions.some(x=>x.pluginId===pluginId && x.shortcutCommandId));
    assert.equal(getPluginUiCapability(nav)?.supported,true);
    const identity={workspace:ref,connectionAttachmentId:principal.attachmentId,connectionGeneration:1};
    const open=async()=> {
      const opened=await pages.request({...identity,kind:"open",pluginId,contributionId:"review"});
      assert.equal(opened.status,"opened",JSON.stringify(opened));
      return {...identity,instanceId:opened.instance.instanceId};
    };
    let instance=await open();
    const query=(target=instance) => pages.queryApi({...target,kind:"queryApi",query:{kind:"capability",id:nav,versions:[1]}}).availability.status;
    const resource=async(intent,target=instance) => {
      const r=await pages.request({...target,kind:"pageResource",intent});
      assert.equal(r.status,"pageResource",JSON.stringify(r));
      return r.reply;
    };
    const issue=(path="docs/notes.txt")=>resource({op:"issue",selection:{kind:"file",path}});
    const use=(resourceRef,target=instance)=>resource({op:"confirm",use:{resourceRef,startLine:2,endLine:3}},target);
    assert.equal(query(),"gesture_required");
    const issued=await issue();assert.equal(issued.kind,"reference");
    assert.equal(query({...instance,workspace:remote}),"unsupported_route");
    assert.equal((await use(issued.resourceRef,{...instance,workspace:remote})).kind,"unavailable");
    assert.equal((await use(issued.resourceRef,{...instance,connectionAttachmentId:"never-attached"})).kind,"unavailable");
    assert.notEqual((await issue("no-report.txt")).kind,"reference");
    const file=join(workspacePath,"docs","notes.txt");
    const saved=file+".during-check"; const bytes=await readFile(file);
    await rename(file,saved);
    try {
      await writeFile(file,bytes);
      assert.equal((await use(issued.resourceRef)).kind,"stale","same bytes in a replacement file are not the same resource");
    } finally { await rename(saved,file); }
    const fresh=await issue(); assert.equal(fresh.kind,"reference");
    const located=await use(fresh.resourceRef);assert.equal(located.kind,"destination");
    assert.equal(located.destination.startLine,2);assert.equal(located.destination.endLine,3);
    assert.match(located.destination.content,/Visible fixture line two/);

    navigationEnabled=false;
    assert.equal(query(),"unsupported_host");
    assert.equal((await issue()).kind,"denied"); assert.equal((await use(fresh.resourceRef)).kind,"stale");
    navigationEnabled=true;
    const beforeRevoke=await issue(); assert.equal(beforeRevoke.kind,"reference");
    await revokePluginCapabilities({storageRoot,pluginId,workspaceKey:workspacePath,uiCapabilityIds:[nav]});
    await runtime.revalidateRevokedGrants(pluginId,storageRoot);
    assert.ok(["stale","unavailable"].includes((await use(beforeRevoke.resourceRef)).kind));
    instance=await open();
    assert.equal(query(),"not_granted");assert.equal((await issue()).kind,"denied");
    console.log("PASS same installed ZIP: catalog vs delivery, SSH and unknown attachment denied, same-content replacement invalidated, feature off and persisted revocation denied", digest);
  } finally {
    await pages.dispose(); gui.dispose(); hub.dispose(); await runtime.dispose(); await resetPluginInstallViews();
  }
}
