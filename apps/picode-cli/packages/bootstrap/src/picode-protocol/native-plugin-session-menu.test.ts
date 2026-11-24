import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { installLocalPlugin, readPluginCapabilityGrants, resolvePluginInstallIdentity, writePluginCapabilityGrants } from "@picode/adapters/plugins";
import { getPluginUiCapability, getPluginUiSlot, PLUGIN_UI_SESSION_MENU_OPEN_DETAILS } from "@picode/contracts";
import { zcodeProtocolMethods } from "@picode/shared";
import { createProtocolNativePluginAttachment } from "./native-plugin-attachment.js";
import { NativePluginRuntimeAuthority } from "./native-plugin-runtime-authority.js";
import { readNativePluginSessionMenu } from "./native-plugin-session-menu.js";
import { ZCodeProtocolAgentServer } from "./server.js";

const entry = {
  kind: "ui", renderer: "native", slot: "session.menu", scope: "session", version: 1,
  capabilities: [PLUGIN_UI_SESSION_MENU_OPEN_DETAILS],
  menuAction: { version: 1, kind: "open-own-installed-details", title: "Installed details" },
};

const slot = getPluginUiSlot("session.menu");
const capability = getPluginUiCapability(PLUGIN_UI_SESSION_MENU_OPEN_DETAILS);
assert.ok(slot && capability);
const candidateCatalog = {
  getPluginUiSlot: (id: string) => id === slot.id ? { ...slot, supported: true } : getPluginUiSlot(id),
  getPluginUiCapability: (id: string) => id === capability.id ? { ...capability, supported: true } : getPluginUiCapability(id),
};

test("staged session menu requires both catalog flags before accessing the runtime", async () => {
  assert.equal(slot.supported, false);
  assert.equal(capability.supported, false);
  const runtime = new Proxy({} as NativePluginRuntimeAuthority, {
    get: () => assert.fail("A staged request must not access the runtime"),
  });
  const params = {
    version: 1, connectionAttachmentId: "desktop", connectionGeneration: 1,
    workspace: { workspacePath: "/workspace" },
  };
  for (const catalog of [
    undefined,
    { ...candidateCatalog, getPluginUiCapability },
    { ...candidateCatalog, getPluginUiSlot },
  ]) {
    const options = catalog ? { catalog } : {};
    assert.deepEqual(await readNativePluginSessionMenu(runtime, params, options), []);
    assert.deepEqual(await readNativePluginSessionMenu(runtime, {
      ...params, selector: { pluginId: "menu-sample@picode-local", contributionId: "details" },
    }, options), []);
  }
});

test("installed session menu candidate requires exact grants and a live local attachment, and lists without changing disk", async () => {
  const temp = process.platform === "win32" ? "D:/tmp" : tmpdir();
  await mkdir(temp, { recursive: true });
  const root = await mkdtemp(join(temp, "picode-menu-"));
  const workspacePath = join(root, "workspace");
  const projectConfigPath = join(workspacePath, ".PiCode");
  const source = join(root, "source");
  const storage = join(root, "store");
  const pluginStorage = join(storage, "cli", "plugins");
  const env = { ...process.env, ZCODE_STORAGE_DIR: storage, ZCODE_DESKTOP_HOME_DIR: join(root, "home"), PI_CODING_AGENT_DIR: join(root, "agent") };
  await mkdir(join(source, ".picode-plugin"), { recursive: true });
  await mkdir(projectConfigPath, { recursive: true });
  await writeFile(join(source, ".picode-plugin", "plugin.json"), JSON.stringify({
    name: "menu-sample", version: "1.0.0",
    contributions: { schemaVersion: 1, entries: [{ ...entry, id: "details" }, { ...entry, id: "other" }] },
  }));
  const zip = process.env.PICODE_TEST_SESSION_MENU_ZIP;
  const installPath = zip || source;
  const approvedIds = zip ? ["open-details"] : ["details", "other"];
  const contributionId = approvedIds[0]!;
  const title = zip ? "打开验收插件详情" : "Installed details";
  const { installed: [record] } = await installLocalPlugin({ path: installPath, storageRoot: pluginStorage });
  assert.ok(record);
  const configFile = join(projectConfigPath, "config.json");
  await writeFile(configFile, JSON.stringify({ plugins: { enabledPlugins: { [record.id]: true } } }));
  const server = new ZCodeProtocolAgentServer({ cwd: workspacePath, env });
  const runtime = new NativePluginRuntimeAuthority({ env, storageRoot: pluginStorage });
  const attachment = createProtocolNativePluginAttachment(() => runtime);
  try {
    const workspace = { workspacePath, workspaceIdentity: "same-path-a" };
    const sibling = { ...workspace, workspaceIdentity: "same-path-b" };
    const grantWorkspace = { ...workspace, workspaceKey: workspace.workspaceIdentity };
    let nextId = 1;
    const call = async (method: string, params: unknown) => {
      const response = await server.handleMessage({ jsonrpc: "2.0", id: nextId++, method, params } as never);
      assert.ok(response);
      if ("error" in response) assert.fail(JSON.stringify(response.error));
      return response.result;
    };
    const attachParams = (id: string, kind: "desktop" | "mobile", generation = 1, target = workspace) => ({
      action: "attach", attachmentId: id, clientKind: kind, connectionGeneration: generation, workspace: { ...target, workspaceKey: target.workspaceIdentity },
    });
    const attach = async (...args: Parameters<typeof attachParams>) => {
      const result = await attachment.request(attachParams(...args));
      assert.equal(result.status, "ok");
    };
    const readParams = (
      id: string,
      generation = 1,
      target = workspace,
      selector?: { pluginId: string; contributionId: string },
    ) => ({
      version: 1, connectionAttachmentId: id, connectionGeneration: generation, workspace: target,
      ...(selector ? { selector } : {}),
    });
    const read = (...args: Parameters<typeof readParams>) =>
      readNativePluginSessionMenu(runtime, readParams(...args), { env, catalog: candidateCatalog });
    const readCapabilities = () => call(zcodeProtocolMethods.pluginsCapabilities, {
      protocolVersion: 2, workspace: grantWorkspace,
    }) as Promise<{
      plugins: Array<{
        pluginId: string;
        installDigest: string;
        installIdentity: string;
        uiCapabilities: Array<{ id: string; state: string }>;
      }>;
    }>;
    const state = (await readCapabilities()).plugins.find(({ pluginId }) => pluginId === record.id);
    assert.ok(state?.installDigest && state.installIdentity);
    const grantMenu = () => call(zcodeProtocolMethods.pluginsGrantCapabilities, {
      workspace: grantWorkspace, protocolVersion: 2, pluginId: record.id,
      expectedInstallDigest: state.installDigest, expectedInstallIdentity: state.installIdentity,
      uiCapabilities: [{ id: PLUGIN_UI_SESSION_MENU_OPEN_DETAILS, scope: "workspace", version: 1 }],
    });
    await grantMenu();
    const grants = readPluginCapabilityGrants(pluginStorage);
    const grant = grants.plugins[record.id]?.ui?.capabilities[0];
    assert.deepEqual(grant?.contributionIds, approvedIds);
    assert.ok(grant);
    await attach("desktop", "desktop");
    // 旧记录缺少审阅的贡献范围时，保持隐藏并允许用户重新批准。
    delete grant.contributionIds;
    await writePluginCapabilityGrants(pluginStorage, grants);
    const legacyState = (await readCapabilities()).plugins.find(({ pluginId }) => pluginId === record.id);
    assert.equal(legacyState?.uiCapabilities.find(({ id }) => id === PLUGIN_UI_SESSION_MENU_OPEN_DETAILS)?.state, "review_required");
    assert.deepEqual(await read("desktop"), []);
    await grantMenu();
    const reapproved = readPluginCapabilityGrants(pluginStorage);
    const reapprovedMenu = reapproved.plugins[record.id]?.ui?.capabilities[0];
    assert.deepEqual(reapprovedMenu?.contributionIds, approvedIds);
    assert.ok(reapprovedMenu);
    reapprovedMenu.contributionIds = [contributionId];
    await writePluginCapabilityGrants(pluginStorage, reapproved);
    await attach("paired", "mobile");
    await attach("sibling", "mobile", 1, sibling);
    // 配置的旧插件 ID 会触发普通加载器写回。列举只读归一化后的配置。
    await writeFile(configFile, JSON.stringify({ plugins: { enabledPlugins: {
      [record.id]: true, "zcode-cua@zcode-plugins-official": false,
    } } }));
    const workspaceFiles = await readdir(workspacePath, { recursive: true });
    const files = await readdir(pluginStorage, { recursive: true });
    const disk = await Promise.all([configFile, join(pluginStorage, "plugin_capability_grants.json"), join(pluginStorage, "installed_plugins.json")].map((file) => readFile(file, "utf8")));
    assert.deepEqual(await read("unattached"), []);
    const attached = await call(zcodeProtocolMethods.nativePluginAttachment, attachParams("desktop", "desktop"));
    assert.equal((attached as { status: string }).status, "ok");
    assert.deepEqual(await call(zcodeProtocolMethods.nativePluginSessionMenu, readParams("desktop")), []);
    assert.deepEqual(await call(zcodeProtocolMethods.nativePluginSessionMenu, readParams("desktop", 1, workspace, {
      pluginId: record.id, contributionId,
    })), []);
    const expected = [{ pluginId: record.id, title, contributionId, grantEpoch: reapproved.plugins[record.id]?.ui?.epoch,
      installIdentity: resolvePluginInstallIdentity(record), hostId: runtime.hostId }];
    assert.deepEqual(await read("desktop"), expected);
    assert.deepEqual(await read("paired"), expected);
    assert.deepEqual(await read("paired", 1, workspace, {
      pluginId: record.id, contributionId,
    }), expected);
    assert.deepEqual(await read("paired", 1, workspace, {
      pluginId: record.id, contributionId: "other",
    }), []);
    assert.deepEqual(await read("sibling", 1, sibling), []);
    assert.deepEqual(await read("paired", 1, { ...workspace, remoteSessionId: "remote" } as typeof workspace), []);
    await attach("paired", "mobile", 2);
    assert.deepEqual(await read("paired"), []);
    assert.deepEqual(await read("paired", 2), expected);
    assert.deepEqual(await readdir(pluginStorage, { recursive: true }), files);
    assert.deepEqual(await readdir(workspacePath, { recursive: true }), workspaceFiles);
    assert.deepEqual(await Promise.all([configFile, join(pluginStorage, "plugin_capability_grants.json"), join(pluginStorage, "installed_plugins.json")].map((file) => readFile(file, "utf8"))), disk);
    await call(zcodeProtocolMethods.pluginsRevokeCapabilities, { workspace: grantWorkspace, protocolVersion: 2, pluginId: record.id, uiCapabilityIds: [PLUGIN_UI_SESSION_MENU_OPEN_DETAILS] });
    assert.deepEqual(await read("desktop"), []);
    await grantMenu();
    const { installed: [replacement] } = await installLocalPlugin({ path: installPath, storageRoot: pluginStorage });
    assert.ok(replacement);
    assert.notEqual(resolvePluginInstallIdentity(replacement), state.installIdentity);
    assert.deepEqual(await read("desktop"), []);
  } finally {
    await runtime.dispose();
    await server.shutdown();
    server.disposeProjections();
    await rm(root, { recursive: true, force: true });
  }
});
