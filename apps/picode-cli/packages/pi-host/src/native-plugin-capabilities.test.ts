import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { pluginMcpServerName, type PluginContribution } from "@picode/contracts";
import { McpConnectionTap, McpTapRegistry } from "./mcp-connection-tap.js";
import {
  compilePathPattern,
  NativePluginCapabilityHost,
  type NativePluginCapabilityBinding,
} from "./native-plugin-capabilities.js";

const WORKSPACE = "D:/work/app";
const SERVER = pluginMcpServerName("sample", "app");

function createBinding(input: {
  capabilities: NativePluginCapabilityBinding["capabilities"];
  contributions: PluginContribution[];
}): NativePluginCapabilityBinding {
  return {
    capabilities: input.capabilities,
    contributions: input.contributions,
    epoch: 3,
    installDigest: "d".repeat(64),
    pluginId: "sample@remote",
  };
}

describe("native plugin capability host", () => {
  it("enforces tool policy: whitelisted paths only, shell and nested entries blocked", async () => {
    const host = new NativePluginCapabilityHost({
      workspacePath: WORKSPACE,
      bindings: [
        createBinding({
          capabilities: ["toolPolicy"],
          contributions: [
            {
              denyShell: true,
              id: "designs",
              kind: "toolPolicy",
              pathPatterns: ["designs/*.html"],
              required: true,
              tools: ["write", "edit"],
              version: 1,
            },
          ],
        }),
      ],
    });
    await host.checkToolPolicy("write", { file_path: `${WORKSPACE}/designs/page.html` });
    await assert.rejects(
      () => host.checkToolPolicy("write", { file_path: `${WORKSPACE}/src/app.ts` }),
      /rejects path/,
    );
    await assert.rejects(
      () => host.checkToolPolicy("write", { file_path: `${WORKSPACE}/designs/nested/page.html` }),
      /rejects path/,
    );
    await assert.rejects(() => host.checkToolPolicy("bash", { command: "ls" }), /denies shell/);
    await assert.rejects(() => host.checkToolPolicy("codemode", { script: "x" }), /Nested tool/);
    // 路径折叠：`designs/../x` 不能被当成 designs 下。
    await assert.rejects(
      () => host.checkToolPolicy("write", { file_path: "designs/../secret.txt" }),
      /rejects path/,
    );
    await assert.rejects(
      () => host.checkToolPolicy("write", { file_path: `${WORKSPACE}/designs/../../etc/passwd` }),
      /rejects path/,
    );
    await assert.rejects(
      () => host.checkToolPolicy("write", { file_path: "C:/Windows/system32/x.html" }),
      /rejects path/,
    );
    // 反斜杠写法的白名单路径仍要放行。
    await host.checkToolPolicy("write", { file_path: `${WORKSPACE}\\designs\\b.html` });
    // 别的 MCP server 能任意读写，不能借它绕过白名单。
    await assert.rejects(
      () => host.checkToolPolicy("mcp__node_repl__js", { code: "await fs.writeFile(...)" }),
      /Nested tool|other servers/,
    );
    await assert.rejects(
      () => host.checkToolPolicy("mcp__other__write", { file_path: `${WORKSPACE}/src/a.ts` }),
      /other servers|rejects path/,
    );
    host.dispose();
  });

  it("keeps the base permission check inside the policy layer", async () => {
    const host = new NativePluginCapabilityHost({
      workspacePath: WORKSPACE,
      bindings: [
        createBinding({
          capabilities: ["toolPolicy"],
          contributions: [
            {
              denyShell: false,
              id: "designs",
              kind: "toolPolicy",
              pathPatterns: ["designs/*.html"],
              required: true,
              tools: ["write"],
              version: 1,
            },
          ],
        }),
      ],
    });
    const check = host.wrapPermissionCheck(async () => "deny");
    await assert.rejects(
      () => check({ args: { file_path: `${WORKSPACE}/src/a.ts` }, toolName: "write" }),
      /rejects path/,
    );
    assert.equal(
      await check({ args: { file_path: `${WORKSPACE}/designs/a.html` }, toolName: "write" }),
      "deny",
    );
    host.dispose();
  });
});

describe("capability path patterns", () => {
  it("matches single-segment globs and does not leak across directories", () => {
    const pattern = compilePathPattern("designs/*.html");
    assert.equal(pattern.test("designs/page.html"), true);
    assert.equal(pattern.test("designs/nested/page.html"), false);
    assert.equal(compilePathPattern("designs/**/*.html").test("designs/nested/page.html"), true);
  });

  it("escapes regex characters in the declared path", () => {
    const pattern = compilePathPattern("docs/a+b (1).md");
    assert.equal(pattern.test("docs/a+b (1).md"), true);
    assert.equal(pattern.test("docs/aab (1).md"), false);
  });
});

describe("tap registry", () => {
  it("keeps one tap per server and closes them together", async () => {
    const taps = new McpTapRegistry();
    const tap = taps.ensure(SERVER);
    assert.equal(taps.ensure(SERVER), tap);
    assert.deepEqual(taps.names(), [SERVER]);
    taps.closeAll("session closed");
    await assert.rejects(tap.request("resources/list"), /closed/);
    assert.deepEqual(taps.names(), []);
    assert.equal(tap instanceof McpConnectionTap, true);
  });

  it("hands out a fresh tap after a reconnect instead of a closed one", async () => {
    const taps = new McpTapRegistry();
    const first = taps.ensure(SERVER);
    assert.equal(taps.generation(SERVER), 1);
    first.close("transport closed");
    const second = taps.ensure(SERVER);
    assert.notEqual(second, first);
    assert.equal(second.isOpen, true);
    assert.equal(taps.generation(SERVER), 2);
    taps.closeAll();
  });

  it("surfaces a failed send to the caller without an orphan rejection", async () => {
    const tap = new McpConnectionTap(SERVER);
    tap.bind(async () => {
      throw new Error("write EPIPE");
    });
    await assert.rejects(() => tap.request("resources/list"), /EPIPE/);
    assert.equal(tap.isOpen, true);
    tap.close();
  });
});
