import assert from "node:assert/strict";
import test from "node:test";
import { pluginMcpServerName, type PluginDiagnostic } from "@picode/contracts";
import type { LoadedPlugin } from "./types.js";
import { parsePluginUiSurfaces } from "./ui-surfaces.js";

function createLoaded(name: string): LoadedPlugin {
  return {
    id: `${name}@remote`,
    manifest: {
      name,
      version: "1.0.0",
      ui: {
        surfaces: [
          {
            availability: "session",
            id: "canvas",
            resourceUri: "ui://canvas/index.html",
            server: "app",
            title: "Canvas",
          },
        ],
      },
    },
    manifestPath: `D:/plugins/${name}/plugin.json`,
    marketplace: "remote",
    rootPath: `D:/plugins/${name}`,
    source: "cache",
  };
}

test("a surface points at the plugin's own connection name", () => {
  const diagnostics: PluginDiagnostic[] = [];
  const surfaces = parsePluginUiSurfaces({
    declaredMcpServerNames: ["app"],
    diagnostics,
    loaded: createLoaded("sample"),
  });
  assert.deepEqual(diagnostics, []);
  assert.equal(surfaces[0]?.server, pluginMcpServerName("sample", "app"));
});

test("a plugin that lost the connection name gets no panel", () => {
  const diagnostics: PluginDiagnostic[] = [];
  // 同名不同来源撞车时连接名判给了别人：留着面板会打开别人的连接读到别人的数据。
  const surfaces = parsePluginUiSurfaces({
    declaredMcpServerNames: ["app"],
    diagnostics,
    loaded: createLoaded("sample"),
    ownedServerNames: new Set<string>(),
  });
  assert.deepEqual(surfaces, []);
});