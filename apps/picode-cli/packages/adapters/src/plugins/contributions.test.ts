import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import type { PluginDiagnostic } from "@picode/contracts";
import { parsePluginContributions } from "@picode/contracts";
import { parsePluginContributionsForPlugin } from "./contributions.js";
import type { LoadedPlugin } from "./types.js";

const DECLARED = ["app"];

describe("plugin contributions manifest", () => {
  it("accepts a full versioned manifest and keeps stable order", () => {
    const parsed = parsePluginContributions({
      declaredMcpServerNames: DECLARED,
      raw: {
        schemaVersion: 1,
        entries: [
          { id: "run", kind: "command", title: "Run", prompt: "Do it" },
          { id: "job", kind: "backgroundWork" },
          { id: "guard", kind: "toolPolicy", tools: ["write"], pathPatterns: ["designs/**"] },
          { id: "style", kind: "mode", modeId: "style", title: "Style", promptSection: "Be brief" },
        ],
      },
    });
    assert.deepEqual(parsed.issues, []);
    assert.deepEqual(
      parsed.contributions.map((entry) => entry.id),
      ["run", "job", "guard", "style"],
    );
    const job = parsed.contributions.find((entry) => entry.id === "job");
    // 只声明一个 server 时动态通道默认绑它。
    assert.equal(job && "server" in job ? job.server : undefined, "app");
  });

  it("rejects an unknown schema version as a whole", () => {
    const parsed = parsePluginContributions({
      declaredMcpServerNames: DECLARED,
      raw: { schemaVersion: 2, entries: [{ id: "run", kind: "command", title: "Run", prompt: "x" }] },
    });
    assert.equal(parsed.contributions.length, 0);
    assert.equal(parsed.issues[0]?.code, "plugin_contribution_unsupported_schema");
    assert.equal(parsed.issues[0]?.severity, "error");
  });

  it("drops a newer required entry but only warns for an optional one", () => {
    const parsed = parsePluginContributions({
      declaredMcpServerNames: DECLARED,
      raw: {
        schemaVersion: 1,
        entries: [
          { id: "future", kind: "command", version: 2, title: "F", prompt: "x" },
          { id: "future-optional", kind: "status", version: 9, required: false },
          { id: "ok", kind: "ask" },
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

  it("rejects duplicate ids, unknown kinds and unknown servers", () => {
    const parsed = parsePluginContributions({
      declaredMcpServerNames: DECLARED,
      raw: {
        schemaVersion: 1,
        entries: [
          { id: "same", kind: "ask" },
          { id: "same", kind: "status" },
          { id: "weird", kind: "teleport" },
          { id: "elsewhere", kind: "ask", server: "other" },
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
        "plugin_contribution_invalid",
      ],
    );
  });

  it("requires an explicit server when several are declared", () => {
    const parsed = parsePluginContributions({
      declaredMcpServerNames: ["a", "b"],
      raw: { schemaVersion: 1, entries: [{ id: "ask", kind: "ask" }] },
    });
    assert.equal(parsed.contributions.length, 0);
    assert.equal(parsed.issues[0]?.code, "plugin_contribution_invalid");
  });
});

describe("plugin contributions diagnostics", () => {
  const roots: string[] = [];
  after(async () => {
    for (const root of roots) await rm(root, { force: true, recursive: true });
  });

  it("maps issues onto plugin diagnostics with the manifest path", async () => {
    const root = await mkdtemp(join(tmpdir(), "picode-contributions-"));
    roots.push(root);
    const diagnostics: PluginDiagnostic[] = [];
    const loaded: LoadedPlugin = {
      id: "sample@remote",
      manifest: {
        name: "sample",
        contributions: { schemaVersion: 1, entries: [{ id: "run", kind: "command" }] },
      },
      manifestPath: join(root, ".zcode-plugin", "plugin.json"),
      marketplace: "remote",
      rootPath: root,
      source: "cache",
    };
    const contributions = parsePluginContributionsForPlugin({
      declaredMcpServerNames: [],
      diagnostics,
      loaded,
    });
    assert.deepEqual(contributions, []);
    assert.equal(diagnostics.length, 1);
    assert.equal(diagnostics[0]?.code, "plugin_contribution_invalid");
    assert.equal(diagnostics[0]?.pluginId, "sample@remote");
    assert.equal(diagnostics[0]?.path, loaded.manifestPath);
  });

  it("keeps legacy manifests untouched", async () => {
    const root = await mkdtemp(join(tmpdir(), "picode-contributions-legacy-"));
    roots.push(root);
    const diagnostics: PluginDiagnostic[] = [];
    const contributions = parsePluginContributionsForPlugin({
      declaredMcpServerNames: ["app"],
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