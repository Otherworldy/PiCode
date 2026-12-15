import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createSubagentsService } from "./subagentsService.js";

async function builtInAgent(service: ReturnType<typeof createSubagentsService>, name: string) {
  const result = await service.list({ workspacePath: "", mode: "settingsUserOnly" });
  const agent = result.agents.find((item) => item.name === name);
  assert.ok(agent, `missing built-in agent ${name}`);
  return agent;
}

test("built-in toggles persist independently and preserve tool overrides", async (t) => {
  const homeDir = await mkdtemp(join(tmpdir(), "subagents-service-"));
  t.after(() => rm(homeDir, { recursive: true, force: true }));
  const options = { homeDir, isDesktopRuntime: true };
  const service = createSubagentsService(options);
  const scout = await builtInAgent(service, "scout");
  assert.equal(scout.enabled, true);
  await Promise.all([
    service.setEnabled({ agentId: scout.id, enabled: false }),
    service.setBuiltInToolOverride({ agentName: "scout", tools: ["read"] }),
    service.setEnabled({ agentId: scout.id, enabled: false }),
  ]);

  const reopened = createSubagentsService(options);
  const disabled = await builtInAgent(reopened, "scout");
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.readOnly, true);
  assert.equal((await builtInAgent(reopened, "worker")).enabled, true);
  const runtime = await reopened.list({ workspacePath: homeDir, mode: "allRuntimeScopes" });
  assert.equal(runtime.agents.find((agent) => agent.id === scout.id)?.enabled, false);
  await reopened.setEnabled({ agentId: scout.id, enabled: true });
  const restored = await builtInAgent(reopened, "scout");
  assert.equal(restored.enabled, true);
  assert.deepEqual(restored.tools, ["read"]);
});

test("a toggle refuses to overwrite unreadable state", async (t) => {
  const homeDir = await mkdtemp(join(tmpdir(), "subagents-service-"));
  t.after(() => rm(homeDir, { recursive: true, force: true }));
  const service = createSubagentsService({ homeDir, isDesktopRuntime: true });
  const scout = await builtInAgent(service, "scout");
  const directory = join(homeDir, ".PiCode", "v2");
  await mkdir(directory, { recursive: true });
  const file = join(directory, "agents-state.json");
  for (const broken of ['{"disabledAgentIds":[', '{"disabledAgentIds":"invalid"}']) {
    await writeFile(file, broken);
    await assert.rejects(service.setEnabled({ agentId: scout.id, enabled: true }));
    assert.equal(await readFile(file, "utf8"), broken);
  }
});

test("built-in tool override is stored, applied and cleared", async () => {
  const homeDir = await mkdtemp(join(tmpdir(), "subagents-service-"));
  const service = createSubagentsService({ homeDir, isDesktopRuntime: true });

  const before = await builtInAgent(service, "researcher");
  assert.ok(!before.tools?.includes("one_search"));
  assert.equal(before.toolsOverride, undefined);

  await service.setBuiltInToolOverride({
    agentName: "researcher",
    tools: ["read", "one_search"],
  });
  const overridden = await builtInAgent(service, "researcher");
  assert.deepEqual(overridden.tools, ["read", "one_search"]);
  assert.deepEqual(overridden.toolsOverride, ["read", "one_search"]);

  const stateFile = join(homeDir, ".PiCode", "v2", "agents-state.json");
  const state = JSON.parse(await readFile(stateFile, "utf8")) as {
    builtInToolOverrides: unknown;
  };
  assert.deepEqual(state.builtInToolOverrides, {
    researcher: { tools: ["read", "one_search"] },
  });

  await service.setBuiltInToolOverride({ agentName: "researcher", tools: null });
  const cleared = await builtInAgent(service, "researcher");
  assert.equal(cleared.toolsOverride, undefined);
  assert.deepEqual(cleared.tools, before.tools);
});

test("inherit and excludeTools shape the effective built-in tools", async () => {
  const homeDir = await mkdtemp(join(tmpdir(), "subagents-service-"));
  const service = createSubagentsService({ homeDir, isDesktopRuntime: true });

  await service.setBuiltInToolOverride({ agentName: "worker", tools: "inherit" });
  const inherit = await builtInAgent(service, "worker");
  assert.deepEqual(inherit.tools, ["*"]);

  await service.setBuiltInToolOverride({
    agentName: "worker",
    tools: "inherit",
    excludeTools: ["bash"],
  });
  const inheritedWithExclusion = await builtInAgent(service, "worker");
  assert.deepEqual(inheritedWithExclusion.tools, ["*"]);
  assert.deepEqual(inheritedWithExclusion.toolsExclude, ["bash"]);

  await service.setBuiltInToolOverride({
    agentName: "worker",
    tools: ["read", "bash", "edit"],
    excludeTools: ["bash"],
  });
  const narrowed = await builtInAgent(service, "worker");
  // 显式列表的排除直接应用，toolsOverride 就是生效列表。
  assert.deepEqual(narrowed.tools, ["read", "edit"]);
  assert.deepEqual(narrowed.toolsOverride, ["read", "edit"]);
  assert.equal(narrowed.toolsExclude, undefined);

  // 空数组是显式“无工具”，不是删除覆盖。
  await service.setBuiltInToolOverride({ agentName: "worker", tools: [] });
  const none = await builtInAgent(service, "worker");
  assert.deepEqual(none.tools, []);
  assert.deepEqual(none.toolsOverride, []);
});

test("unknown built-in role names are rejected instead of written as dead keys", async () => {
  const homeDir = await mkdtemp(join(tmpdir(), "subagents-service-"));
  const service = createSubagentsService({ homeDir, isDesktopRuntime: true });
  await assert.rejects(
    () =>
      service.setBuiltInToolOverride({
        agentName: "general-purpose" as never,
        tools: ["read"],
      }),
    /无效内置 Subagent 身份/,
  );
});

test("an invalid PiCode manifest suppresses installed plugin agents", async (t) => {
  const homeDir = await mkdtemp(join(tmpdir(), "subagents-service-"));
  t.after(() => rm(homeDir, { recursive: true, force: true }));
  const cliRoot = join(homeDir, ".PiCode", "cli");
  const pluginStorage = join(cliRoot, "plugins");
  const installPath = join(pluginStorage, "test-plugin");
  const id = "test-plugin@test-market";
  for (const directory of [".picode-plugin", ".zcode-plugin", "agents"]) {
    await mkdir(join(installPath, directory), { recursive: true });
  }
  await writeFile(
    join(cliRoot, "config.json"),
    JSON.stringify({ plugins: { enabledPlugins: { [id]: true } } }),
  );
  await writeFile(
    join(pluginStorage, "installed_plugins.json"),
    JSON.stringify({
      plugins: [{ id, installPath, name: "test-plugin", scope: "user" }],
    }),
  );
  await writeFile(join(installPath, ".zcode-plugin", "plugin.json"), '{"name":"test-plugin"}');
  await writeFile(
    join(installPath, "agents", "example.md"),
    "---\nname: example\ndescription: Example agent\n---\nAnswer helpfully.\n",
  );
  const service = createSubagentsService({ homeDir, isDesktopRuntime: true });
  const list = () => service.list({ workspacePath: "", mode: "settingsUserOnly" });
  assert.ok((await list()).pluginAgents?.some((agent) => agent.pluginId === id));

  await writeFile(join(installPath, ".picode-plugin", "plugin.json"), "{");
  assert.equal(
    (await list()).pluginAgents?.some((agent) => agent.pluginId === id),
    false,
  );
});
