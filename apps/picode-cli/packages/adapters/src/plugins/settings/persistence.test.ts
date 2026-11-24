import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { join as joinPath } from "node:path";
import { createFilePluginSettingsPersistence } from "./persistence.js";
import { PLUGIN_SETTINGS_VERSION_KEY } from "./contract.js";

const roots: string[] = [];
after(async () => {
  for (const root of roots) await rm(root, { force: true, recursive: true });
});

async function workspace(prefix: string): Promise<{ home: string; root: string }> {
  const home = await mkdtemp(join(tmpdir(), `${prefix}-home-`));
  const root = await mkdtemp(join(tmpdir(), `${prefix}-ws-`));
  roots.push(home, root);
  return { home, root };
}

function options(input: { home: string; root: string }) {
  return {
    env: {} as Record<string, string | undefined>,
    userConfigPath: joinPath(input.home, "user", "config.json"),
    workingDirectory: input.root,
  };
}

describe("file plugin settings persistence", () => {
  it("reads back what it writes to the workspace layer only", async () => {
    const ws = await workspace("plugin-persistence");
    const persistence = createFilePluginSettingsPersistence(options(ws));

    await persistence.write({
      clear: [],
      pluginId: "demo@market",
      scope: "workspace",
      set: { region: "eu", [PLUGIN_SETTINGS_VERSION_KEY]: 1 },
    });

    const layer = await persistence.read({ pluginId: "demo@market", scope: "workspace" });
    assert.deepEqual(layer, { values: { region: "eu", [PLUGIN_SETTINGS_VERSION_KEY]: 1 } });

    // User 层不能把 Workspace 覆盖投影成自己的值。
    const userLayer = await persistence.read({ pluginId: "demo@market", scope: "user" });
    assert.equal(userLayer, undefined);
  });

  it("keeps user and workspace layers separate and clears on request", async () => {
    const ws = await workspace("plugin-persistence");
    const persistence = createFilePluginSettingsPersistence(options(ws));

    await persistence.write({
      clear: [],
      pluginId: "demo@market",
      scope: "user",
      set: { region: "us", retries: 3, [PLUGIN_SETTINGS_VERSION_KEY]: 1 },
    });
    await persistence.write({
      clear: [],
      pluginId: "demo@market",
      scope: "workspace",
      set: { region: "eu", [PLUGIN_SETTINGS_VERSION_KEY]: 1 },
    });

    assert.deepEqual((await persistence.read({ pluginId: "demo@market", scope: "user" }))?.values, {
      region: "us",
      retries: 3,
      [PLUGIN_SETTINGS_VERSION_KEY]: 1,
    });
    assert.deepEqual(
      (await persistence.read({ pluginId: "demo@market", scope: "workspace" }))?.values,
      { region: "eu", [PLUGIN_SETTINGS_VERSION_KEY]: 1 },
    );

    await persistence.write({
      clear: ["region"],
      pluginId: "demo@market",
      scope: "workspace",
      set: { [PLUGIN_SETTINGS_VERSION_KEY]: 1 },
    });
    assert.deepEqual(
      (await persistence.read({ pluginId: "demo@market", scope: "workspace" }))?.values,
      { [PLUGIN_SETTINGS_VERSION_KEY]: 1 },
    );
  });

  it("writes through the existing workspace config file without creating a second one", async () => {
    const ws = await workspace("plugin-persistence");
    const persistence = createFilePluginSettingsPersistence(options(ws));
    await persistence.write({
      clear: [],
      pluginId: "demo@market",
      scope: "workspace",
      set: { region: "eu" },
    });

    const expected = join(ws.root, ".PiCode", "config.json");
    const raw = JSON.parse(await readFile(expected, "utf-8"));
    assert.deepEqual(raw.plugins.options["demo@market"], { region: "eu" });
  });

  it("writes the user layer to the existing user config file", async () => {
    const ws = await workspace("plugin-persistence");
    const persistence = createFilePluginSettingsPersistence(options(ws));
    await persistence.write({
      clear: [],
      pluginId: "demo@market",
      scope: "user",
      set: { region: "us" },
    });
    const raw = JSON.parse(await readFile(join(ws.home, "user", "config.json"), "utf-8"));
    assert.deepEqual(raw.plugins.options["demo@market"], { region: "us" });
  });

  it("does not invent values when the config file is missing", async () => {
    const ws = await workspace("plugin-persistence");
    await mkdir(join(ws.root, ".PiCode"), { recursive: true });
    await writeFile(join(ws.root, ".PiCode", "config.json"), "{ invalid json", "utf-8");
    const persistence = createFilePluginSettingsPersistence(options(ws));
    // 损坏配置在既有装载语义里是 diagnostics + 空配置：这里读不到层，但不能当成已存值。
    const layer = await persistence.read({ pluginId: "demo@market", scope: "workspace" });
    assert.equal(layer, undefined);
  });
});
