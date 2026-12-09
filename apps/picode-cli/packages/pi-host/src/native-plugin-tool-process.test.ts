import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, describe, it } from "node:test";
import { ZCODE_NATIVE_PLUGIN_HOST_COMMAND } from "@picode/contracts";
import {
  invokeNativePluginTool,
  resolveNativePluginToolRuntime,
} from "./native-plugin-tool-process.js";

/**
 * 子进程调用验收：真实 node 子进程 + 真实 stdio，覆盖协议帧、预算、取消与回收。
 * 每个夹具都写在临时目录里，不改动仓库内文件。
 */

const fixtureRoot = mkdtempSync(join(tmpdir(), "picode-native-plugin-tool-"));

after(() => {
  try {
    rmSync(fixtureRoot, { force: true, recursive: true });
  } catch {
    // 极端情况下子进程还持有句柄：临时目录留下的代价远小于测试假失败。
  }
});

function script(name: string, source: string): string {
  const path = join(fixtureRoot, name);
  writeFileSync(path, `${source.trim()}\n`);
  return path;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
}

/** 正常收尾：收到 invoke 后提问一次，拿到 answer 再回 result。 */
const ASK_ONCE = `
import { createInterface } from "node:readline";
const send = (frame) => process.stdout.write(\`\${JSON.stringify(frame)}\\n\`);
const lines = createInterface({ input: process.stdin });
let invoke;
for await (const line of lines) {
  const frame = JSON.parse(line);
  if (frame.type === "invoke") {
    invoke = frame;
    send({ type: "ask", questions: [{ id: "q1" }] });
    continue;
  }
  if (frame.type === "answer") {
    send({
      type: "result",
      text: JSON.stringify({
        args: invoke.args,
        cwd: process.cwd(),
        result: frame.result,
        version: invoke.version,
      }),
    });
  }
}
`;

function notificationFixture(name: string, frames: unknown[]): string {
  return script(
    `${name}.mjs`,
    `
import { createInterface } from "node:readline";
const lines = createInterface({ input: process.stdin });
for await (const line of lines) {
  const frame = JSON.parse(line);
  if (frame.type !== "invoke" || frame.version !== 1) throw new Error("Unexpected host frame");
  const notifications = ${JSON.stringify(frames)};
  for (const notification of notifications) process.stdout.write(JSON.stringify(notification) + "\\n");
  process.stdout.write(JSON.stringify({ type: "result", text: "done" }) + "\\n");
}
`,
  );
}

function invokeFixture(
  entryPath: string,
  kind: "ask" | "status",
  status?: (key: string, text: string) => void,
): Promise<string> {
  return invokeNativePluginTool({
    args: {},
    kind,
    ask: async () => assert.fail("unexpected questionnaire"),
    status,
    entryPath,
    rootPath: fixtureRoot,
    signal: new AbortController().signal,
  });
}

function hangFixture(name: string): { entryPath: string; pidPath: string } {
  const pidPath = join(fixtureRoot, `${name}.pid`);
  return {
    entryPath: script(
      `${name}.mjs`,
      `
import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(pidPath)}, String(process.pid));
await new Promise((resolveDelay) => setTimeout(resolveDelay, 60000));
`,
    ),
    pidPath,
  };
}

async function expectRejection(promise: Promise<unknown>, code: string): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    const coded = error as NodeJS.ErrnoException;
    assert.equal(coded.code, code, `unexpected error: ${coded.message}`);
    return coded;
  }
  return assert.fail(`expected the invocation to fail with ${code}`);
}

async function waitForFile(path: string, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      if (readFileSync(path, "utf8").trim().length > 0) return;
    } catch {
      // 子进程还没写：继续等。
    }
    if (Date.now() > deadline) assert.fail(`fixture never wrote ${path}`);
    await delay(20);
  }
}

async function waitForProcessGone(pid: number, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      process.kill(pid, 0);
    } catch {
      return;
    }
    if (Date.now() > deadline) assert.fail(`child process ${pid} is still running`);
    await delay(20);
  }
}

describe("resolveNativePluginToolRuntime", () => {
  it("runs the entry with the current node executable and no host prefix", () => {
    const runtime = resolveNativePluginToolRuntime({
      entryPath: "plugins/app/tool.mjs",
      env: { PATH: "/bin" },
      execPath: "/usr/local/bin/node",
      isSea: false,
    });
    assert.equal(runtime.command, "/usr/local/bin/node");
    assert.deepEqual(runtime.args, [resolve("plugins/app/tool.mjs")]);
    assert.equal(runtime.env.PATH, "/bin");
    assert.equal(runtime.env.ELECTRON_RUN_AS_NODE, undefined);
  });

  it("keeps only OS bootstrap variables and PATH in the child env", () => {
    const runtime = resolveNativePluginToolRuntime({
      entryPath: "tool.mjs",
      env: {
        PATH: "/bin",
        HOME: "/home/dev",
        TMPDIR: "/tmp",
        SYSTEMROOT: "C:\\\\Windows",
        APPDATA: "C:\\\\Users\\\\dev\\\\AppData\\\\Roaming",
        LANG: "zh_CN.UTF-8",
        // 下面这些一律不能进插件子进程：宿主凭据、模型 key、代理和运行时钩子。
        ZCODE_CUA_BROKER_SOCKET: "/run/broker.sock",
        ZCODE_PLUGIN_AUTHORITY: "authority",
        ANTHROPIC_API_KEY: "sk-ant-secret",
        OPENAI_API_KEY: "sk-openai-secret",
        HTTPS_PROXY: "http://proxy.invalid:8080",
        NODE_OPTIONS: "--import tsx",
        ZCODE_STORAGE_DIR: "/home/dev/.zcode",
      },
      execPath: "/usr/local/bin/node",
      isSea: false,
    });
    assert.deepEqual(Object.keys(runtime.env).sort(), [
      "APPDATA",
      "HOME",
      "LANG",
      "PATH",
      "SYSTEMROOT",
      "TMPDIR",
    ]);
    assert.equal(runtime.env.PATH, "/bin");
  });

  it("goes through the native plugin host command inside a SEA binary", () => {
    const runtime = resolveNativePluginToolRuntime({
      entryPath: "plugins/app/tool.mjs",
      env: {},
      execPath: "C:/PiCode/picode.exe",
      isSea: true,
    });
    assert.equal(runtime.command, "C:/PiCode/picode.exe");
    // 不能复用 CUA 专用的 __zcode-plugin-host：那条命令会要求官方插件身份并恢复 broker 凭据。
    assert.deepEqual(runtime.args, [
      ZCODE_NATIVE_PLUGIN_HOST_COMMAND,
      resolve("plugins/app/tool.mjs"),
    ]);
    assert.notEqual(ZCODE_NATIVE_PLUGIN_HOST_COMMAND, "__zcode-plugin-host");
    // 打包态 execPath 不是 node：缺这个 env 会按完整 Electron 启动。
    assert.equal(runtime.env.ELECTRON_RUN_AS_NODE, "1");
  });

  it("marks electron and helper executables as node mode", () => {
    const runtime = resolveNativePluginToolRuntime({
      entryPath: "tool.mjs",
      env: {},
      execPath: "/Applications/PiCode Helper (Renderer)",
      isSea: false,
    });
    assert.equal(runtime.env.ELECTRON_RUN_AS_NODE, "1");
  });
});

describe("invokeNativePluginTool", () => {
  it("asks once and returns the child result", async () => {
    const entryPath = script("ask-once.mjs", ASK_ONCE);
    const answers = { answers: [{ id: "q1", value: "yes" }] };
    const questions: unknown[] = [];
    let askSignal: AbortSignal | undefined;
    const text = await invokeNativePluginTool({
      args: { topic: "ship" },
      kind: "ask",
      ask: async (value, signal) => {
        questions.push(value);
        askSignal = signal;
        return answers;
      },
      entryPath,
      rootPath: fixtureRoot,
      signal: new AbortController().signal,
    });

    const parsed = JSON.parse(text) as {
      args: unknown;
      cwd: string;
      result: unknown;
      version: number;
    };
    assert.deepEqual(parsed.args, { topic: "ship" });
    // answer 帧原样携带 ask 的结果对象：子进程按 `answers` / `cancelled` 分流。
    assert.deepEqual(parsed.result, answers);
    assert.equal(parsed.version, 1);
    // 子进程 cwd 是插件根：入口按相对路径读自己的资源。
    assert.equal(parsed.cwd.toLowerCase(), fixtureRoot.toLowerCase());
    assert.equal(questions.length, 1);
    assert.deepEqual(questions[0], [{ id: "q1" }]);
    // 收尾时待答项被解除，界面上不会留一个永远等不到回执的问题。
    assert.equal(askSignal?.aborted, true);
  });

  it("dispatches status and progress from a real child without waiting for replies", async () => {
    const entry = notificationFixture("notifications", [
      { type: "status", key: "job", text: "Starting" },
      { type: "progress", id: "job", label: "Indexing", current: 0, total: 2 },
      { type: "status", key: "job", text: "Finishing" },
      { type: "progress", id: "job" },
    ]);
    const events: Array<[string, string]> = [];

    assert.equal(
      await invokeFixture(entry, "status", (key, text) => events.push([key, text])),
      "done",
    );
    assert.deepEqual(events, [
      ["status:job", "Starting"],
      ["progress:job", "Indexing 0/2"],
      ["status:job", "Finishing"],
      ["progress:job", "job"],
    ]);
  });

  it("rejects frames outside the binding kind and notifications without a port", async () => {
    const status = notificationFixture("wrong-status", [
      { type: "status", key: "job", text: "Denied" },
    ]);
    const progress = notificationFixture("wrong-progress", [{ type: "progress", id: "job" }]);
    const ask = notificationFixture("wrong-ask", [{ type: "ask", questions: [] }]);
    const project = () => assert.fail("unexpected notification");

    await expectRejection(invokeFixture(status, "ask", project), "plugin_tool_protocol_error");
    await expectRejection(invokeFixture(progress, "ask", project), "plugin_tool_protocol_error");
    await expectRejection(invokeFixture(ask, "status", project), "plugin_tool_protocol_error");
    await expectRejection(invokeFixture(status, "status"), "plugin_tool_protocol_error");
  });

  it("stops dispatching when the status port rejects a notification", async () => {
    const entry = notificationFixture("revoked-notifications", [
      { type: "status", key: "job", text: "Working" },
      { type: "progress", id: "job" },
    ]);
    const revoked = Object.assign(new Error("plugin_capability_revoked"), {
      code: "plugin_capability_revoked",
    });
    const keys: string[] = [];
    const error = await expectRejection(
      invokeFixture(entry, "status", (key) => {
        keys.push(key);
        throw revoked;
      }),
      "plugin_capability_revoked",
    );
    assert.equal(error, revoked);
    assert.deepEqual(keys, ["status:job"]);
  });

  it("rejects invalid or oversized notification fields before dispatch", async () => {
    const invalid = [
      { type: "status", key: "", text: "Working" },
      { type: "status", key: "x".repeat(65), text: "Working" },
      { type: "status", key: "job", text: "x".repeat(401) },
      { type: "status", key: "job", text: null },
      { type: "progress", id: "x".repeat(65) },
      { type: "progress", id: "job", label: "x".repeat(201) },
      { type: "progress", id: "job", current: -1 },
      { type: "progress", id: "job", total: Number.MAX_SAFE_INTEGER + 1 },
      { type: "progress", id: "job", current: "1" },
    ];
    for (const [index, frame] of invalid.entries()) {
      const entry = notificationFixture(`invalid-notification-${index}`, [frame]);
      await expectRejection(
        invokeFixture(entry, "status", () => assert.fail("invalid notification was projected")),
        "plugin_tool_protocol_error",
      );
    }
  });

  it("enforces a shared limit of 20 notifications per second", async () => {
    const entry = notificationFixture(
      "notification-flood",
      Array.from({ length: 21 }, (_, index) =>
        index % 2 === 0
          ? { type: "status", key: "job", text: "Working" }
          : { type: "progress", id: "job" },
      ),
    );
    const keys: string[] = [];
    const error = await expectRejection(
      invokeFixture(entry, "status", (key) => keys.push(key)),
      "plugin_tool_protocol_error",
    );
    assert.match(error.message, /rate limit/);
    assert.equal(keys.length, 20);
  });

  it("enforces a shared limit of 64 distinct notification keys per call", async () => {
    const entry = script(
      "notification-keys.mjs",
      `
import { setTimeout as delay } from "node:timers/promises";
for (let index = 0; index < 65; index++) {
  if (index > 0 && index % 20 === 0) await delay(1100);
  const frame = index < 40
    ? { type: "status", key: "job" + index, text: "Working" }
    : { type: "progress", id: "job" + (index - 40) };
  process.stdout.write(JSON.stringify(frame) + "\\n");
}
process.stdout.write(JSON.stringify({ type: "result", text: "done" }) + "\\n");
`,
    );
    const keys = new Set<string>();
    const error = await expectRejection(
      invokeFixture(entry, "status", (key) => keys.add(key)),
      "plugin_tool_protocol_error",
    );
    assert.match(error.message, /key limit/);
    assert.equal(keys.size, 64);
  });

  it("keeps no budget while the human is answering", async () => {
    const entryPath = script("ask-once.mjs", ASK_ONCE);
    const started = Date.now();
    const text = await invokeNativePluginTool({
      args: {},
      kind: "ask",
      ask: async () => {
        await delay(300);
        return { answers: { ok: true } };
      },
      entryPath,
      phaseTimeoutMs: 100,
      rootPath: fixtureRoot,
      signal: new AbortController().signal,
    });

    assert.ok(Date.now() - started >= 300);
    assert.deepEqual((JSON.parse(text) as { result: unknown }).result, { answers: { ok: true } });
  });

  it("fails the startup phase and kills the child when the budget expires", async () => {
    const hang = hangFixture("budget");
    const error = await expectRejection(
      invokeNativePluginTool({
        args: {},
        kind: "ask",
        ask: async () => ({ answers: {} }),
        entryPath: hang.entryPath,
        phaseTimeoutMs: 150,
        rootPath: fixtureRoot,
        signal: new AbortController().signal,
      }),
      "plugin_tool_timeout",
    );

    assert.match(error.message, /startup phase exceeded 150ms/);
    await waitForFile(hang.pidPath);
    await waitForProcessGone(Number(readFileSync(hang.pidPath, "utf8").trim()));
  });

  it("aborts the pending question and kills the child", async () => {
    const pidPath = join(fixtureRoot, "abort.pid");
    const entryPath = script(
      "ask-then-hang.mjs",
      `
import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(pidPath)}, String(process.pid));
process.stdout.write(\`\${JSON.stringify({ type: "ask", questions: [{ id: "q1" }] })}\\n\`);
await new Promise((resolveDelay) => setTimeout(resolveDelay, 60000));
`,
    );
    const controller = new AbortController();
    let askSignal: AbortSignal | undefined;
    const invocation = invokeNativePluginTool({
      args: {},
      kind: "ask",
      ask: (_questions, signal) => {
        askSignal = signal;
        return new Promise(() => undefined);
      },
      entryPath,
      rootPath: fixtureRoot,
      signal: controller.signal,
    });
    await delay(150);
    controller.abort();

    await expectRejection(invocation, "plugin_tool_aborted");
    assert.equal(askSignal?.aborted, true);
    await waitForFile(pidPath);
    await waitForProcessGone(Number(readFileSync(pidPath, "utf8").trim()));
  });

  it("keeps the abort reason that names a revoked authorization", async () => {
    const hang = hangFixture("revoked");
    const controller = new AbortController();
    const revoked = new Error("plugin_capability_revoked");
    const invocation = invokeNativePluginTool({
      args: {},
      kind: "ask",
      ask: async () => ({ answers: {} }),
      entryPath: hang.entryPath,
      rootPath: fixtureRoot,
      signal: controller.signal,
    });
    // 子进程刚起就被撤销：授权计时器在工作，答案不可能再送给插件。
    await waitForFile(hang.pidPath);
    controller.abort(revoked);

    // 调用方只带 message（见 native-plugin-tool-host）：原样透出，不改成 aborted。
    const error = await invocation.then(
      () => assert.fail("expected the revoked invocation to fail"),
      (reason: unknown) => reason,
    );
    assert.equal(error, revoked);
    await waitForProcessGone(Number(readFileSync(hang.pidPath, "utf8").trim()));
  });

  it("never reports success for a cancelled questionnaire", async () => {
    const answered = join(fixtureRoot, "cancelled-answer.json");
    const entryPath = script(
      "answer-anyway.mjs",
      `
import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
const send = (frame) => process.stdout.write(\`\${JSON.stringify(frame)}\\n\`);
const lines = createInterface({ input: process.stdin });
for await (const line of lines) {
  const frame = JSON.parse(line);
  if (frame.type === "invoke") {
    send({ type: "ask", questions: [] });
    continue;
  }
  if (frame.type === "answer") {
    writeFileSync(${JSON.stringify(answered)}, JSON.stringify(frame));
    send({ type: "result", text: "should not win" });
  }
}
`,
    );
    await expectRejection(
      invokeNativePluginTool({
        args: {},
        kind: "ask",
        ask: async () => ({ cancelled: true }),
        entryPath,
        rootPath: fixtureRoot,
        signal: new AbortController().signal,
      }),
      "plugin_tool_cancelled",
    );
    // 取消也要回执给子进程，而且取消事实必须写在帧里。
    assert.deepEqual(JSON.parse(readFileSync(answered, "utf8")), {
      result: { cancelled: true },
      type: "answer",
    });
  });

  it("keeps the ask port error instead of rewriting it", async () => {
    const entryPath = script("ask-once.mjs", ASK_ONCE);
    const revoked = Object.assign(new Error("plugin_capability_revoked"), {
      code: "plugin_capability_revoked",
    });
    const error = await expectRejection(
      invokeNativePluginTool({
        args: {},
        kind: "ask",
        ask: async () => {
          throw revoked;
        },
        entryPath,
        rootPath: fixtureRoot,
        signal: new AbortController().signal,
      }),
      "plugin_capability_revoked",
    );
    assert.equal(error, revoked);
  });

  it("reports the child error frame as a failure", async () => {
    const entryPath = script(
      "error-frame.mjs",
      `
process.stdout.write(\`\${JSON.stringify({ type: "error", message: "boom" })}\\n\`);
await new Promise((resolveDelay) => setTimeout(resolveDelay, 60000));
`,
    );
    const error = await expectRejection(
      invokeNativePluginTool({
        args: {},
        kind: "ask",
        ask: async () => ({ answers: {} }),
        entryPath,
        rootPath: fixtureRoot,
        signal: new AbortController().signal,
      }),
      "plugin_tool_failed",
    );
    assert.match(error.message, /boom/);
  });

  it("fails when the child exits without a result", async () => {
    const entryPath = script("exit-early.mjs", "process.exit(0);");
    await expectRejection(
      invokeNativePluginTool({
        args: {},
        kind: "ask",
        ask: async () => ({ answers: {} }),
        entryPath,
        rootPath: fixtureRoot,
        signal: new AbortController().signal,
      }),
      "plugin_tool_exited",
    );
  });

  it("releases the pending question when the child exits while waiting", async () => {
    const entryPath = script(
      "ask-then-exit.mjs",
      `
const send = (frame) => process.stdout.write(\`\${JSON.stringify(frame)}\\n\`);
send({ type: "ask", questions: [{ id: "q1" }] });
// 问完就退出：等用户期间没有墙钟预算，宿主必须靠进程结束解除等待而不是超时。
setTimeout(() => process.exit(0), 50);
`,
    );
    let askSignal: AbortSignal | undefined;
    const invocation = invokeNativePluginTool({
      args: {},
      kind: "ask",
      ask: (_questions, signal) => {
        askSignal = signal;
        return new Promise(() => undefined);
      },
      entryPath,
      // 比等待时间大得多：失败必须来自子进程结束，不是阶段预算。
      phaseTimeoutMs: 30_000,
      rootPath: fixtureRoot,
      signal: new AbortController().signal,
    });
    const error = await Promise.race([
      expectRejection(invocation, "plugin_tool_exited"),
      delay(4000).then(() =>
        assert.fail("the invocation kept waiting after the child process exited"),
      ),
    ]);
    assert.match(error.message, /exited \(code 0/);
    // 待答项也要解除：界面上不能留一个永远等不到回执的问题。
    assert.equal(askSignal?.aborted, true);
  });

  it("rejects a second ask frame in one invocation", async () => {
    const entryPath = script(
      "two-asks.mjs",
      `
const send = (frame) => process.stdout.write(\`\${JSON.stringify(frame)}\\n\`);
send({ type: "ask", questions: [] });
send({ type: "ask", questions: [] });
await new Promise((resolveDelay) => setTimeout(resolveDelay, 60000));
`,
    );
    const error = await expectRejection(
      invokeNativePluginTool({
        args: {},
        kind: "ask",
        ask: async () => ({ answers: {} }),
        entryPath,
        rootPath: fixtureRoot,
        signal: new AbortController().signal,
      }),
      "plugin_tool_protocol_error",
    );
    assert.match(error.message, /second ask frame/);
  });

  it("rejects a frame that is not valid JSON", async () => {
    const entryPath = script(
      "bad-json.mjs",
      `
process.stdout.write("not json\\n");
await new Promise((resolveDelay) => setTimeout(resolveDelay, 60000));
`,
    );
    await expectRejection(
      invokeNativePluginTool({
        args: {},
        kind: "ask",
        ask: async () => ({ answers: {} }),
        entryPath,
        rootPath: fixtureRoot,
        signal: new AbortController().signal,
      }),
      "plugin_tool_protocol_error",
    );
  });

  it("bounds a frame that never ends its line", async () => {
    const entryPath = script(
      "flood.mjs",
      `
process.stdout.write("x".repeat(2 * 1024 * 1024));
await new Promise((resolveDelay) => setTimeout(resolveDelay, 60000));
`,
    );
    const error = await expectRejection(
      invokeNativePluginTool({
        args: {},
        kind: "ask",
        ask: async () => ({ answers: {} }),
        entryPath,
        rootPath: fixtureRoot,
        signal: new AbortController().signal,
      }),
      "plugin_tool_protocol_error",
    );
    assert.match(error.message, /frame exceeds 1048576 bytes/);
  });

  it("surfaces a child that cannot load the entry without leaking its stderr", async () => {
    const error = await expectRejection(
      invokeNativePluginTool({
        args: {},
        kind: "ask",
        ask: async () => ({ answers: {} }),
        entryPath: join(fixtureRoot, "missing-entry.mjs"),
        rootPath: fixtureRoot,
        signal: new AbortController().signal,
      }),
      "plugin_tool_exited",
    );
    // 子进程 stderr 是插件自己写的内容：可以本地诊断，但不能出现在回给模型的错误里。
    assert.doesNotMatch(error.message, /stderr:/);
    assert.match(error.message, /before returning a result/);
  });

  it("refuses to start once the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    await expectRejection(
      invokeNativePluginTool({
        args: {},
        kind: "ask",
        ask: async () => ({ answers: {} }),
        entryPath: join(fixtureRoot, "missing.mjs"),
        rootPath: fixtureRoot,
        signal: controller.signal,
      }),
      "plugin_tool_aborted",
    );
  });

  it("requires a finite non-interactive budget", async () => {
    await expectRejection(
      invokeNativePluginTool({
        args: {},
        kind: "ask",
        ask: async () => ({ answers: {} }),
        entryPath: join(fixtureRoot, "missing.mjs"),
        phaseTimeoutMs: Number.POSITIVE_INFINITY,
        rootPath: fixtureRoot,
        signal: new AbortController().signal,
      }),
      "plugin_tool_invalid_input",
    );
  });
});

it("only the dedicated binding speaks one interaction frame and ordered result", async()=>{
  const {invokeInteractionTool}=await import("./native-plugin-tool-process.js");
  const declaration={version:1,title:"Review",fields:[{id:"evidence",label:"Screenshot",accepts:["image"]}]};
  const entryPath=script("review-capture.mjs",`
import {createInterface} from "node:readline";const reader=createInterface({input:process.stdin});
for await(const line of reader){ const f=JSON.parse(line);
 if(f.type==="invoke") console.log(JSON.stringify({type:"interaction",request:${JSON.stringify(declaration)}}));
 if(f.type==="answer") console.log(JSON.stringify({type:"result",content:[{type:"text",text:f.result.status}]}));
}`);
  const port={entryPath,rootPath:fixtureRoot,args:{},signal:AbortSignal.timeout(5000)};
  const output=await invokeInteractionTool({...port,request:async(value)=>{assert.deepEqual(value,declaration);return {status:"cancelled"};}});
  assert.deepEqual(output,{type:"result",content:[{type:"text",text:"cancelled"}]});
  await assert.rejects(invokeNativePluginTool({...port,kind:"ask",ask:async()=>({cancelled:true})}),{code:"plugin_tool_protocol_error"});
});
