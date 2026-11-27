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

  it("activates whenMode readOnly toolPolicy dynamically and blocks write, shell, and picode_subagent", async () => {
    const host = new NativePluginCapabilityHost({
      workspacePath: WORKSPACE,
      bindings: [
        createBinding({
          capabilities: ["toolPolicy"],
          contributions: [
            {
              denyShell: true,
              id: "plan-readonly",
              kind: "toolPolicy",
              pathPatterns: [],
              readOnly: true,
              required: true,
              tools: ["plan_submit", "plan_progress"],
              version: 1,
              whenMode: "plan",
            },
          ],
        }),
      ],
    });
    // 模式未激活时不拦截任何工具。
    await host.checkToolPolicy("write", { file_path: `${WORKSPACE}/src/app.ts` });
    await host.checkToolPolicy("bash", { command: "echo ok" });
    await host.checkToolPolicy("picode_subagent", { agent: "scout", task: "inspect" });

    // 激活其他插件同名模式时不生效。
    host.setActiveMode({ pluginId: "other@remote", modeId: "plan" });
    await host.checkToolPolicy("write", { file_path: `${WORKSPACE}/src/app.ts` });

    // 激活所属插件的 plan 模式后，仅放行只读工具与白名单工具，拦截写/壳/子代理/嵌套入口。
    host.setActiveMode({ pluginId: "sample@remote", modeId: "plan" });
    await host.checkToolPolicy("read", { path: `${WORKSPACE}/src/app.ts` });
    await host.checkToolPolicy("grep", { pattern: "foo" });
    await host.checkToolPolicy("plan_submit", { markdown: "# Plan" });
    await assert.rejects(
      () => host.checkToolPolicy("write", { file_path: `${WORKSPACE}/src/app.ts` }),
      /read-only mode blocks tool write/,
    );
    await assert.rejects(
      () => host.checkToolPolicy("edit", { path: `${WORKSPACE}/src/app.ts` }),
      /read-only mode blocks tool edit/,
    );
    await assert.rejects(() => host.checkToolPolicy("bash", { command: "rm -rf ." }), /denies shell/);
    await assert.rejects(
      () => host.checkToolPolicy("picode_subagent", { agent: "worker", task: "edit files" }),
      /Nested tool/,
    );
    await assert.rejects(() => host.checkToolPolicy("codemode", { code: "x" }), /Nested tool/);

    // 退出模式后恢复正常。
    host.setActiveMode(null);
    await host.checkToolPolicy("write", { file_path: `${WORKSPACE}/src/app.ts` });
    await host.checkToolPolicy("picode_subagent", { agent: "scout", task: "inspect" });
    host.dispose();
  });

  it("keeps shell investigation available only for policies that opt in with allowShell", async () => {
    const host = new NativePluginCapabilityHost({
      workspacePath: WORKSPACE,
      bindings: [
        createBinding({
          capabilities: ["toolPolicy"],
          contributions: [
            {
              allowShell: true,
              denyShell: false,
              id: "plan-readonly",
              kind: "toolPolicy",
              pathPatterns: [],
              readOnly: true,
              required: true,
              tools: ["plan_submit"],
              version: 1,
              whenMode: "plan",
            },
          ],
        }),
      ],
    });
    host.setActiveMode({ pluginId: "sample@remote", modeId: "plan" });

    // allowShell：终端调研放行，文件写入仍被只读策略拦住。
    await host.checkToolPolicy("bash", { command: "git status" });
    await host.checkToolPolicy("powershell", { command: "Get-ChildItem" });
    await host.checkToolPolicy("read", { path: `${WORKSPACE}/src/app.ts` });
    await assert.rejects(
      () => host.checkToolPolicy("write", { file_path: `${WORKSPACE}/src/app.ts` }),
      /read-only mode blocks tool write/,
    );
    // 隐藏的嵌套入口不因放开 shell 而连带放开。
    await assert.rejects(() => host.checkToolPolicy("codemode", { code: "x" }), /Nested tool/);
    await assert.rejects(() => host.checkToolPolicy("node_repl", { code: "x" }), /Nested tool/);
    await assert.rejects(
      () => host.checkToolPolicy("picode_subagent", { agent: "worker", task: "edit files" }),
      /Nested tool/,
    );
    host.dispose();
  });

  it("keeps denying shell when another active policy omits allowShell or sets denyShell", async () => {
    const contributions: PluginContribution[] = [
      {
        allowShell: true,
        denyShell: false,
        id: "plan-readonly",
        kind: "toolPolicy",
        pathPatterns: [],
        readOnly: true,
        required: true,
        tools: ["plan_submit"],
        version: 1,
        whenMode: "plan",
      },
      {
        denyShell: true,
        id: "designs-only",
        kind: "toolPolicy",
        pathPatterns: ["designs/*.html"],
        required: true,
        tools: ["write", "edit"],
        version: 1,
      },
    ];
    const host = new NativePluginCapabilityHost({
      workspacePath: WORKSPACE,
      bindings: [createBinding({ capabilities: ["toolPolicy"], contributions })],
    });
    host.setActiveMode({ pluginId: "sample@remote", modeId: "plan" });
    // 任一策略收紧 shell 即生效：只收紧不放宽。
    await assert.rejects(() => host.checkToolPolicy("bash", { command: "ls" }), /denies shell/);
    host.dispose();

    // 省略 allowShell 时保持历史的最严格语义。
    const legacyHost = new NativePluginCapabilityHost({
      workspacePath: WORKSPACE,
      bindings: [
        createBinding({
          capabilities: ["toolPolicy"],
          contributions: [
            {
              denyShell: false,
              id: "plan-readonly",
              kind: "toolPolicy",
              pathPatterns: [],
              readOnly: true,
              required: true,
              tools: ["plan_submit"],
              version: 1,
              whenMode: "plan",
            },
          ],
        }),
      ],
    });
    legacyHost.setActiveMode({ pluginId: "sample@remote", modeId: "plan" });
    await assert.rejects(() => legacyHost.checkToolPolicy("bash", { command: "ls" }), /denies shell/);
    legacyHost.dispose();
  });

  it("allows verified host-registered ask tools in readOnly mode by exact name without bypassing spoofs or revocation", async () => {
    let askGranted = true;
    const host = new NativePluginCapabilityHost({
      workspacePath: WORKSPACE,
      isReadOnlyHostTool: (toolName) => askGranted && toolName === "ask_user_question",
      bindings: [
        createBinding({
          capabilities: ["toolPolicy"],
          contributions: [
            {
              denyShell: true,
              id: "plan-readonly",
              kind: "toolPolicy",
              pathPatterns: [],
              readOnly: true,
              required: true,
              tools: ["plan_submit", "plan_progress"],
              version: 1,
              whenMode: "plan",
            },
          ],
        }),
      ],
    });
    host.setActiveMode({ pluginId: "sample@remote", modeId: "plan" });

    // 已授权并由宿主注册的精确 ask_user_question 放行。
    await host.checkToolPolicy("ask_user_question", { questions: [] });
    // 同后缀冒名工具与 MCP 工具绝不放行。
    await assert.rejects(
      () => host.checkToolPolicy("evil__ask_user_question", {}),
      /read-only mode blocks tool evil__ask_user_question/,
    );
    await assert.rejects(
      () => host.checkToolPolicy("mcp__other__ask_user_question", {}),
      /MCP tools from other servers are blocked/,
    );
    // 运行中撤销授权后立即重新拦截。
    askGranted = false;
    await assert.rejects(
      () => host.checkToolPolicy("ask_user_question", { questions: [] }),
      /read-only mode blocks tool ask_user_question/,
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
