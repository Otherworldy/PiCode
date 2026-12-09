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
import { PluginGuiHub } from "@picode/pi-host";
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
      contributions: { schemaVersion: 1, entries: [surface, gesture, gated] },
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
        capabilities: [git, absent].map(workspaceGrant),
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
    const pages = createProtocolNativePluginPage(() => runtime, {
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
