import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, it } from "node:test";
import {
  isNativePluginToolContribution,
  parsePluginContributions,
  pluginMcpServerName,
  type PluginDiagnostic,
} from "@picode/contracts";
import { parsePluginContributionsForPlugin } from "./contributions.js";
import { NodePluginAdapter } from "./index.js";
import { reviewPluginInstallTree } from "./install-review.js";
import type { LoadedPlugin } from "./types.js";

const TOOL = { name: "native_tool", description: "Native tool", inputSchema: { type: "object" } };

const roots: string[] = [];
after(async () => {
  for (const root of roots) await rm(root, { force: true, recursive: true });
});

async function tempDir(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "picode-contributions-"));
  roots.push(root);
  return root;
}

describe("plugin contributions manifest", () => {
  it("keeps supported and unsupported declarative entries in manifest order without MCP", () => {
    const parsed = parsePluginContributions({
      raw: {
        schemaVersion: 1,
        entries: [
          { id: "run", kind: "command", title: "Run", prompt: "Do it" },
          { id: "guard", kind: "toolPolicy", tools: ["write"], pathPatterns: ["designs/**"] },
          { id: "style", kind: "mode", modeId: "style", title: "Style", promptSection: "Be brief" },
          { id: "retry", kind: "turnSignal" },
          { id: "review", kind: "review", title: "Review" },
          { id: "catalog", kind: "modelCatalog", providerName: "example" },
        ],
      },
    });
    assert.deepEqual(parsed.issues, []);
    assert.deepEqual(
      parsed.contributions.map((entry) => entry.id),
      ["run", "guard", "style", "retry", "review", "catalog"],
    );
    assert.deepEqual(parsed.contributions.filter(isNativePluginToolContribution), []);
  });

  it("rejects an unknown schema version as a whole", () => {
    const parsed = parsePluginContributions({
      raw: {
        schemaVersion: 2,
        entries: [{ id: "run", kind: "command", title: "Run", prompt: "x" }],
      },
    });
    assert.equal(parsed.contributions.length, 0);
    assert.equal(parsed.issues[0]?.code, "plugin_contribution_unsupported_schema");
    assert.equal(parsed.issues[0]?.severity, "error");
  });

  it("drops a newer required entry but only warns for an optional one", () => {
    const parsed = parsePluginContributions({
      raw: {
        schemaVersion: 1,
        entries: [
          { id: "future", kind: "command", version: 2, title: "F", prompt: "x" },
          { id: "future-optional", kind: "status", version: 9, required: false },
          { id: "ok", kind: "ask", version: 2, entry: "ask.mjs", tool: TOOL },
        ],
      },
    });
    assert.deepEqual(
      parsed.contributions.map((entry) => entry.id),
      ["ok"],
    );
    const codes = parsed.issues.map((issue) => [issue.code, issue.severity]);
    assert.deepEqual(codes, [
      ["plugin_contribution_unsupported_version", "error"],
      ["plugin_contribution_unsupported_version", "warning"],
    ]);
  });

  it("rejects duplicate ids, unknown kinds and empty tool policies", () => {
    const parsed = parsePluginContributions({
      raw: {
        schemaVersion: 1,
        entries: [
          { id: "same", kind: "ask", version: 2, entry: "ask.mjs", tool: TOOL },
          { id: "same", kind: "status", version: 2, entry: "status.mjs", tool: TOOL },
          { id: "weird", kind: "teleport" },
          { id: "empty-policy", kind: "toolPolicy", tools: ["write"] },
        ],
      },
    });
    assert.deepEqual(
      parsed.contributions.map((entry) => entry.id),
      ["same"],
    );
    assert.deepEqual(
      parsed.issues.map((issue) => issue.code),
      [
        "plugin_contribution_duplicate_id",
        "plugin_contribution_invalid",
        "plugin_contribution_invalid",
      ],
    );
  });

  for (const kind of ["ask", "status"] as const) {
    it(`accepts standalone ${kind} v2 and narrows it to a native tool`, () => {
      const entry = `./native/${kind}.mjs`;
      const parsed = parsePluginContributions({
        raw: { schemaVersion: 1, entries: [{ id: kind, kind, version: 2, entry, tool: TOOL }] },
      });
      assert.deepEqual(parsed.issues, []);
      const native = parsed.contributions.filter(isNativePluginToolContribution);
      assert.equal(native.length, 1);
      assert.deepEqual(native[0], {
        id: kind,
        required: true,
        version: 2,
        kind,
        entry,
        tool: TOOL,
      });
    });

    it(`rejects ${kind} v2 with a server, invalid entry, or invalid tool`, () => {
      const base = { kind, version: 2, entry: `native/${kind}.mjs`, tool: TOOL };
      const parsed = parsePluginContributions({
        raw: {
          schemaVersion: 1,
          entries: [
            { ...base, id: "server", server: "app" },
            { ...base, id: "server-empty", server: "" },
            { ...base, id: "server-null", server: null },
            { ...base, id: "escaping", entry: `../${kind}.mjs` },
            { ...base, id: "not-module", entry: `${kind}.js` },
            { ...base, id: "no-tool", tool: undefined },
            { ...base, id: "wrong-schema", tool: { ...TOOL, inputSchema: [] } },
          ],
        },
      });
      assert.deepEqual(parsed.contributions, []);
      assert.deepEqual(
        parsed.issues.map((issue) => issue.code),
        Array(7).fill("plugin_contribution_invalid"),
      );
    });
  }

  it("rejects server fields on declarative entries too", () => {
    const parsed = parsePluginContributions({
      raw: {
        schemaVersion: 1,
        entries: [
          { id: "guard", kind: "toolPolicy", tools: ["bash"], denyShell: true, server: false },
          { id: "review", kind: "review", title: "Review", server: "app" },
        ],
      },
    });
    assert.deepEqual(parsed.contributions, []);
    assert.deepEqual(
      parsed.issues.map((issue) => issue.code),
      ["plugin_contribution_invalid", "plugin_contribution_invalid"],
    );
  });
});

describe("plugin contributions diagnostics", () => {
  it("maps issues onto plugin diagnostics with the manifest path", async () => {
    const root = await tempDir();
    const diagnostics: PluginDiagnostic[] = [];
    const loaded: LoadedPlugin = {
      id: "sample@remote",
      manifest: {
        name: "sample",
        contributions: { schemaVersion: 1, entries: [{ id: "run", kind: "command" }] },
      },
      manifestPath: join(root, ".picode-plugin", "plugin.json"),
      marketplace: "remote",
      rootPath: root,
      source: "cache",
    };
    const contributions = parsePluginContributionsForPlugin({ diagnostics, loaded });
    assert.deepEqual(contributions, []);
    assert.equal(diagnostics.length, 1);
    assert.equal(diagnostics[0]?.code, "plugin_contribution_invalid");
    assert.equal(diagnostics[0]?.pluginId, "sample@remote");
    assert.equal(diagnostics[0]?.path, loaded.manifestPath);
  });

  it("drops retired contributions from mixed-plugin loading and review without disabling MCP", async () => {
    const rootPath = await tempDir();
    const storageRoot = await tempDir();
    const manifestPath = join(rootPath, ".picode-plugin", "plugin.json");
    await mkdir(dirname(manifestPath));
    await writeFile(
      manifestPath,
      JSON.stringify({
        name: "mixed",
        mcpServers: { app: { type: "stdio", command: "node", args: ["standard.mjs"] } },
        contributions: {
          schemaVersion: 1,
          entries: [
            { id: "old-ask", kind: "ask", version: 1, server: "app" },
            { id: "old-status", kind: "status", server: "app", required: true },
            { id: "old-job", kind: "backgroundWork", version: 1 },
            { id: "status", kind: "status", version: 2, entry: "status.mjs", tool: TOOL },
            { id: "skill", kind: "skill", path: "skills/demo" },
            { id: "guard", kind: "toolPolicy", tools: ["bash"], denyShell: true },
            { id: "retry", kind: "turnSignal" },
            { id: "review", kind: "review", title: "Review" },
            { id: "catalog", kind: "modelCatalog", providerName: "example" },
          ],
        },
      }),
    );
    const loaded = await new NodePluginAdapter({ storageRoot }).discoverPlugins({
      config: {
        dirs: [rootPath],
        enabled: true,
        enabledPlugins: { "mixed@inline": true },
        extraKnownMarketplaces: {},
        options: {},
        suppressedBuiltins: [],
      },
      storageRoot,
      workingDirectory: rootPath,
    });
    assert.deepEqual(Object.keys(loaded.mcpServers), [pluginMcpServerName("mixed", "app")]);
    const plugin = loaded.plugins[0];
    assert.ok(plugin?.enabled);
    assert.deepEqual(
      plugin.contributions?.map((entry) => entry.id),
      ["status", "skill", "guard", "retry", "review", "catalog"],
    );
    assert.ok(plugin.contributions?.every((entry) => !("server" in entry)));
    assert.deepEqual(
      loaded.diagnostics
        .filter((issue) => issue.code.startsWith("plugin_contribution_"))
        .map(({ code, severity }) => [code, severity]),
      [
        ["plugin_contribution_unsupported_version", "warning"],
        ["plugin_contribution_unsupported_version", "error"],
        ["plugin_contribution_unsupported_version", "warning"],
      ],
    );
    const review = await reviewPluginInstallTree({
      canAuthorize: true,
      pluginId: plugin.id,
      rootPath,
    });
    assert.deepEqual(review.capabilities, [
      "skill",
      "status",
      "toolPolicy",
      "turnSignal",
      "review",
      "modelCatalog",
    ]);
    assert.deepEqual(review.unsupportedCapabilities, ["turnSignal", "review", "modelCatalog"]);
  });

  it("keeps legacy manifests untouched", async () => {
    const root = await tempDir();
    const diagnostics: PluginDiagnostic[] = [];
    const contributions = parsePluginContributionsForPlugin({
      diagnostics,
      loaded: {
        id: "legacy@remote",
        manifest: { name: "legacy" },
        manifestPath: join(root, "plugin.json"),
        marketplace: "remote",
        rootPath: root,
        source: "cache",
      },
    });
    assert.deepEqual(contributions, []);
    assert.deepEqual(diagnostics, []);
  });
});
