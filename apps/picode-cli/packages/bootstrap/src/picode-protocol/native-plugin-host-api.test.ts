/**
 * ask v2 原生插件 Host API 验收：真实 Pi 会话 + 真实 stdio 项目服务 + 外部构建的
 * `picode-ask-me` 发布 ZIP。覆盖 `docs/specs/picode-native-plugin-host-api.md` 的
 * 四条主路径：
 *
 * - 模型请求直接看到 `ask_user_question`，插件不启动 MCP 通道；
 * - 提问先登记再交给实际模型，等待期间没有墙钟超时，应答经 V4 `resolveInteraction` 成交；
 * - 问卷取消后以明确的取消终态收尾，待答项清空且会话继续可用；
 * - 对话投影是 AskUserQuestion 问卷卡，而不是 MCP 工具行。
 *
 * 运行（仓库根目录，先用 `PICODE_ASK_ME_PLUGIN_ZIP` 指定外部构建产物）：
 * `pnpm exec tsx --test apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-host-api.test.ts`
 * 未指定 ZIP 时跳过，不用夹具替代发布件验收。
 * 需要验证「等待超过此前 MCP 通道 30s 超时」时设 `PICODE_ASK_ME_HUMAN_WAIT_MS=31000`。
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { pluginMcpServerName } from "@picode/contracts";
import type { HostedSession } from "@picode/pi-host";
import { interactionBackgroundHandlers } from "../picode-protocol-v4/commands/handlers/interaction-background.js";
import type { V4CommandCoreHost } from "../picode-protocol-v4/commands/types.js";
import { SessionsIndexProjection } from "../picode-protocol-v4/sessions-index-projection.js";
import { ZCodeProtocolAgentServer } from "./server.js";
import type { ZCodeProtocolAgentServerContext } from "./server-types.js";

const pluginZip = process.env.PICODE_ASK_ME_PLUGIN_ZIP;
const pluginVersion = process.env.PICODE_ASK_ME_PLUGIN_VERSION ?? "0.2.0";
/** 等待时长超过此前 MCP 通道 30s 的请求超时即说明人答阶段没有共用该预算。 */
const humanWaitMs = Number(process.env.PICODE_ASK_ME_HUMAN_WAIT_MS ?? 2_000);
const ASK_PROMPT = "请使用原生问答工具展示问卷";
const FOLLOW_UP_PROMPT = "取消之后继续普通对话";
const REVOKE_PROMPT = "打开问卷后撤销授权";

interface ModelTool {
  type?: string;
  function?: { name?: string; description?: string; parameters?: unknown };
}

interface ModelMessage {
  role: string;
  content?: unknown;
}

interface ModelRequest {
  messages: ModelMessage[];
  tools?: ModelTool[];
}

interface AskManifest {
  name: string;
  version: string;
  mcpServers?: Record<string, unknown>;
  contributions: {
    entries: Array<{
      kind: string;
      version: number;
      server?: string;
      entry?: string;
      tool?: { name: string; description: string; inputSchema: Record<string, unknown> };
    }>;
  };
}

const askQuestions = [
  {
    question: "选择界面风格？",
    header: "外观",
    options: [
      { label: "紧凑", description: "一屏展示", preview: "**紧凑**预览" },
      { label: "宽松" },
    ],
  },
  {
    question: "需要哪些输出？",
    header: "输出",
    multiSelect: true,
    options: [{ label: "Markdown, 表格" }, { label: "JSON" }],
  },
];

const cancelQuestions = [
  {
    question: "取消测试是否继续？",
    header: "取消",
    options: [{ label: "继续" }, { label: "停止" }],
  },
];

/** 首轮模型先提问，收到答案后再追问一次。 */
function createModelProvider() {
  const requests: ModelRequest[] = [];
  const emitted = new Set<string>();
  const scripts = new Map([
    [ASK_PROMPT, askQuestions],
    [REVOKE_PROMPT, cancelQuestions],
  ]);
  function chunk(delta: Record<string, unknown>, finishReason: string | null): string {
    return `data: ${JSON.stringify({
      id: "acceptance",
      object: "chat.completion.chunk",
      choices: [{ index: 0, delta, finish_reason: finishReason }],
    })}\n\ndata: [DONE]\n\n`;
  }
  async function readRequest(request: IncomingMessage): Promise<ModelRequest> {
    const chunks: Buffer[] = [];
    for await (const part of request) chunks.push(Buffer.from(part));
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as ModelRequest;
  }
  const server = createServer(async (request, response) => {
    if (request.url !== "/v1/chat/completions") {
      response.writeHead(404);
      response.end();
      return;
    }
    const body = await readRequest(request);
    requests.push(body);
    const lastUser = [...body.messages].reverse().find((message) => message.role === "user");
    const text =
      typeof lastUser?.content === "string" ? lastUser.content : JSON.stringify(lastUser?.content);
    const trigger = [...scripts.keys()].find((key) => text.includes(key));
    // 轮次起点是最后一条消息为 user；工具执行后的续写请求最后一条是 tool。
    const atTurnStart = body.messages.at(-1)?.role === "user";
    const hasToolResult = body.messages.some((message) => message.role === "tool");
    const isFollowUpAsk = trigger === ASK_PROMPT && body.messages.at(-1)?.role === "tool";
    const requestKey = isFollowUpAsk ? "same-turn-follow-up" : trigger;
    response.writeHead(200, { "content-type": "text/event-stream" });
    const questions = isFollowUpAsk ? cancelQuestions : trigger && scripts.get(trigger);
    if (requestKey && questions && (atTurnStart || isFollowUpAsk) && !emitted.has(requestKey)) {
      emitted.add(requestKey);
      response.end(
        chunk(
          {
            tool_calls: [
              {
                index: 0,
                id: `call-acceptance-${emitted.size}`,
                type: "function",
                function: { name: "ask_user_question", arguments: JSON.stringify({ questions }) },
              },
            ],
          },
          "tool_calls",
        ),
      );
      return;
    }
    response.end(chunk({ content: hasToolResult ? "answers received" : "plain reply" }, "stop"));
  });
  return { requests, server };
}

async function waitFor<T>(message: string, read: () => T | undefined): Promise<T> {
  const deadline = performance.now() + 10_000;
  do {
    const value = read();
    if (value !== undefined) return value;
    await delay(20);
  } while (performance.now() < deadline);
  assert.fail(message);
}

async function within<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
    timer.unref();
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

test(
  "ask v2 registers a direct Host tool, waits for a real answer, cancels and projects a questionnaire",
  { timeout: 180_000 },
  async (t) => {
    if (!pluginZip) {
      t.skip("set PICODE_ASK_ME_PLUGIN_ZIP to run the external artifact acceptance");
      return;
    }
    await access(pluginZip);

    const root = await mkdtemp(join(tmpdir(), "picode-native-ask-acceptance-"));
    const workspacePath = join(root, "workspace");
    const workspace = { workspaceKey: workspacePath, workspacePath };
    const home = join(root, "home");
    const env = {
      HOME: home,
      USERPROFILE: home,
      ZCODE_DESKTOP_HOME_DIR: home,
      ZCODE_STORAGE_DIR: join(root, "storage"),
      PI_CODING_AGENT_DIR: join(root, "agent"),
      NO_PROXY: "localhost,127.0.0.1",
      no_proxy: "localhost,127.0.0.1",
    };
    const previousEnv = Object.keys(env).map((key) => [key, process.env[key]] as const);
    t.after(async () => {
      for (const [key, value] of previousEnv) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await rm(root, { force: true, recursive: true });
    });

    Object.assign(process.env, env);
    await Promise.all(
      [workspacePath, home, env.PI_CODING_AGENT_DIR].map((dir) => mkdir(dir, { recursive: true })),
    );

    // 外部构建产物就是被验收对象：先确认文件与附带的校验值一致。
    const artifact = await readFile(pluginZip);
    const sha256 = createHash("sha256").update(artifact).digest("hex");
    try {
      const sidecar = (await readFile(`${pluginZip}.sha256`, "utf8")).trim().split(/\s+/u)[0];
      assert.equal(sha256, sidecar, "the ZIP must match its published sha256 sidecar");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }

    const provider = createModelProvider();
    await new Promise<void>((resolve, reject) => {
      provider.server.once("error", reject);
      provider.server.listen(0, "127.0.0.1", resolve);
    });
    const port = (provider.server.address() as { port: number }).port;
    await writeFile(
      join(env.PI_CODING_AGENT_DIR, "models.json"),
      JSON.stringify({
        providers: {
          acceptance: {
            baseUrl: `http://127.0.0.1:${port}/v1`,
            api: "openai-completions",
            apiKey: "local-test",
            models: [
              {
                id: "ask-test",
                name: "Local acceptance",
                reasoning: false,
                input: ["text"],
                contextWindow: 32_000,
                maxTokens: 4_096,
                cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
              },
            ],
          },
        },
      }),
    );

    let protocol: ZCodeProtocolAgentServer | undefined;
    let hosted: HostedSession | undefined;
    try {
      protocol = new ZCodeProtocolAgentServer({
        cwd: workspacePath,
        env,
        createZCodeApp() {
          assert.fail("ask v2 must run through the hosted Pi session, not the legacy app runtime");
        },
      });
      let seq = 0;
      const request = (method: string, params: Record<string, unknown>) =>
        protocol!.handleMessage({
          id: ++seq,
          method,
          params: { workspace, ...params },
        } as never);
      const rpc = async (method: string, params: Record<string, unknown>) => {
        const response = await request(method, params);
        assert.ok(response && "result" in response, `${method}: ${JSON.stringify(response)}`);
        return response.result as Record<string, unknown>;
      };

      const installed = await rpc("plugins/installLocal", { path: pluginZip });
      const records = installed.installedPlugins as Array<Record<string, unknown>>;
      const record = records.find((item) => item.id === "picode-ask-me@picode-local");
      assert.ok(
        record,
        `ZIP must install as a local plugin: ${JSON.stringify(installed.diagnostics)}`,
      );
      assert.equal(record.version, pluginVersion);
      assert.ok(typeof record.installPath === "string");
      const manifest = JSON.parse(
        await readFile(join(record.installPath as string, ".picode-plugin/plugin.json"), "utf8"),
      ) as AskManifest;
      assert.equal(manifest.name, "picode-ask-me");
      assert.equal(manifest.mcpServers, undefined, "the v2 package must not declare an MCP server");
      const contribution = manifest.contributions.entries.find((entry) => entry.kind === "ask");
      assert.ok(contribution, "the package must declare an ask contribution");
      assert.equal(contribution.version, 2);
      assert.equal(contribution.server, undefined, "ask v2 must not use an MCP server");
      assert.equal(contribution.entry, "src/native.mjs");
      assert.equal(contribution.tool?.name, "ask_user_question");

      const pluginId = record.id as string;
      await rpc("plugins/setEnabled", { pluginId, enabled: true, scope: "user" });
      const context = Reflect.get(protocol, "context") as ZCodeProtocolAgentServerContext;
      assert.ok(context.piHost, "the protocol server must expose the hosted Pi session");
      hosted = await context.piHost.create({ workspacePath });
      const session = hosted;
      const granted = await rpc("plugins/grantCapabilities", {
        pluginId,
        capabilities: ["ask"],
        protocolVersion: 1,
      });
      const grantState = granted.state as {
        capabilities: Array<{ kind: string; state: string }>;
      };
      assert.ok(
        grantState.capabilities.some((item) => item.kind === "ask" && item.state === "granted"),
        JSON.stringify(grantState),
      );

      await session.reloadResources();
      await session.setModel("acceptance", "ask-test", "off");
      session.setCollaborationMode("yolo");

      const taps = session.mcpTaps;
      assert.ok(taps, "the hosted session must expose the production tap registry");
      // v2 不声明 server，也不回退到 MCP：既没有插件通道，也没有默认通道。
      const pluginServerName = pluginMcpServerName(manifest.name, "app");
      assert.equal(taps.get(pluginServerName), undefined);
      assert.equal(
        taps.generation(pluginServerName),
        0,
        "ask v2 must never connect a plugin MCP server",
      );

      const sidebar = new SessionsIndexProjection(workspacePath, "acceptance");
      const updateSidebar = () => {
        sidebar.upsertFromConversation(session.projector.getSnapshot(), {
          createdAt: 1,
          lastActivityAt: 2,
        });
      };
      const disposeSidebar = session.onDeltas(updateSidebar);
      t.after(disposeSidebar);
      const readSidebar = () => sidebar.getSnapshot().sessions[0];

      const toolRows = () =>
        session.projector.getSnapshot().rows.window.filter((row) => row.kind === "toolCall");
      const toolTexts = () =>
        provider.requests
          .flatMap((modelRequest) => modelRequest.messages)
          .filter((message) => message.role === "tool")
          .map((message) => JSON.stringify(message.content));
      const answer = (interactionId: string, payload: Record<string, unknown>) =>
        interactionBackgroundHandlers.resolveInteraction(
          { getRecord: () => ({ hosted: session }) } as unknown as V4CommandCoreHost,
          {
            commandId: `acceptance-${++seq}`,
            clientId: "acceptance",
            sessionId: session.sessionId,
            type: "resolveInteraction",
            payload: { interactionId, answer: payload },
            issuedAt: Date.now(),
          } as never,
        );

      // ── 1. 直连工具 + 人答 ────────────────────────────────────────────────
      const admission = await session.bridge.admitSend({
        text: ASK_PROMPT,
        commandId: "acceptance-ask",
        clientId: "acceptance",
        delivery: "startNow",
        streaming: false,
      });
      assert.equal(admission.kind, "prompt");
      const pending = await waitFor(
        "the native ask must be projected as a pending interaction",
        () => session.projector.getSnapshot().pendingInteractions[0],
      );
      const pendingPayload = pending.payload as {
        kind: string;
        toolName?: string;
        toolCallId?: string;
        questions?: Array<{
          question: string;
          multiSelect?: boolean;
          options: Array<Record<string, unknown>>;
        }>;
      };
      assert.equal(readSidebar()?.pendingInteraction?.interactionId, pending.interactionId);
      assert.equal(readSidebar()?.pendingInteractionSummary?.userInputCount, 1);
      assert.equal(pendingPayload.kind, "userInput");
      assert.equal(pendingPayload.toolName, "AskUserQuestion");
      assert.ok(pendingPayload.toolCallId);
      assert.deepEqual(
        pendingPayload.questions?.map((question) => question.question),
        askQuestions.map((question) => question.question),
      );
      assert.deepEqual(pendingPayload.questions?.[0]?.options[0], {
        value: "紧凑",
        ...askQuestions[0]!.options[0],
      });
      assert.equal(pendingPayload.questions?.[1]?.multiSelect, true);
      assert.deepEqual(
        session.ui.snapshot().pending.map((item) => item.interactionId),
        [pending.interactionId],
      );

      // 标题摘要也会打模型，按「带工具定义」挑真正的 agent 请求。
      const firstRequest = provider.requests.find((item) => (item.tools ?? []).length > 0);
      assert.ok(firstRequest, "the turn must reach the real model provider");
      const toolNames = (firstRequest.tools ?? []).map((tool) => tool.function?.name ?? "");
      assert.ok(
        toolNames.includes("ask_user_question"),
        `ask_user_question must be offered directly to the model: ${toolNames.join(",")}`,
      );
      assert.ok(
        toolNames.every((name) => !name.startsWith("mcp__")),
        `ask v2 must not reach the model through MCP: ${toolNames.join(",")}`,
      );
      assert.equal(
        toolNames.includes("codemode"),
        false,
        "without MCP servers the model must not get the MCP codemode tool",
      );
      const askTool = (firstRequest.tools ?? []).find(
        (tool) => tool.function?.name === "ask_user_question",
      );
      assert.equal(askTool?.function?.description, contribution.tool?.description);
      assert.deepEqual(
        (askTool?.function?.parameters as { required?: string[] } | undefined)?.required,
        ["questions"],
      );

      // 人答阶段不消耗非交互预算：默认先等 2s 证明没有立刻超时；
      // `PICODE_ASK_ME_HUMAN_WAIT_MS=31000` 可复现「等过此前 MCP 通道 30s 超时」。
      await delay(humanWaitMs);
      assert.equal(
        session.projector.getSnapshot().pendingInteractions[0]?.interactionId,
        pending.interactionId,
        "waiting for the user must not time out or drop the question",
      );

      await answer(pending.interactionId, {
        action: "accept",
        content: {
          answers: {
            [askQuestions[0]!.question]: "我选自定义布局",
            [askQuestions[1]!.question]: "Markdown, 表格, JSON, 也要附注, 保留逗号",
          },
          answer_0: "我选自定义布局",
          answer_1: ["Markdown, 表格", "JSON", "也要附注, 保留逗号"],
        },
      });
      assert.equal(readSidebar()?.pendingInteraction, undefined);
      assert.equal(readSidebar()?.pendingInteractionSummary, undefined);
      // ── 2. 同一轮追问并取消 ─────────────────────────────────────────────
      const pendingCancel = await waitFor(
        "the second ask must be projected before it is cancelled",
        () => session.projector.getSnapshot().pendingInteractions[0],
      );
      assert.notEqual(pendingCancel.interactionId, pending.interactionId);
      assert.equal((pendingCancel.payload as { toolName?: string }).toolName, "AskUserQuestion");
      assert.equal(readSidebar()?.pendingInteraction?.interactionId, pendingCancel.interactionId);
      await answer(pendingCancel.interactionId, { action: "cancel" });
      assert.equal(readSidebar()?.pendingInteraction, undefined);
      assert.equal(readSidebar()?.pendingInteractionSummary, undefined);
      await within(session.waitTurn(), 20_000, "a cancelled ask must not hang the session");
      assert.deepEqual(session.projector.getSnapshot().pendingInteractions, []);
      assert.deepEqual(session.ui.snapshot().pending, []);
      const answerText = toolTexts().find((text) => text.includes("选择界面风格"));
      assert.ok(answerText, "the answers must come back to the real model as a tool result");
      for (const value of ["我选自定义布局", "Markdown, 表格", "JSON", "也要附注, 保留逗号"]) {
        assert.ok(answerText.includes(value), `${value} missing from the tool result`);
      }
      const askRow = toolRows().find((row) => row.toolName === "AskUserQuestion");
      assert.ok(askRow, "the questionnaire must be projected as AskUserQuestion");
      assert.equal(askRow.toolCallId, pendingPayload.toolCallId);
      // 取消是明确的终态：模型必须收到取消/拒绝，而不是一个悬而未决的调用。
      const declined = toolTexts().find((text) => /cancel|declined/iu.test(text));
      assert.ok(declined, "the cancellation must be reported to the model as a tool result");
      assert.match(declined, /cancel|declined/iu);
      const cancelledRow = toolRows().at(-1);
      assert.equal(cancelledRow?.toolName, "AskUserQuestion");
      assert.equal(cancelledRow?.turnId, askRow.turnId);
      assert.ok(
        cancelledRow?.status === "success" || cancelledRow?.status === "error",
        `the cancelled ask must reach a terminal state: ${String(cancelledRow?.status)}`,
      );
      assert.ok(
        toolRows().every((row) => !row.toolName.startsWith("mcp__")),
        "cancellation must not turn the questionnaire into an MCP row",
      );

      // ── 3. 取消后会话继续可用，工具仍由宿主直连提供 ────────────────────────
      const followUp = await session.bridge.admitSend({
        text: FOLLOW_UP_PROMPT,
        commandId: "acceptance-follow-up",
        clientId: "acceptance",
        delivery: "startNow",
        streaming: false,
      });
      assert.equal(followUp.kind, "prompt");
      await within(session.waitTurn(), 20_000, "the session must stay usable after a cancel");
      const lastRequest = provider.requests.at(-1);
      assert.ok(lastRequest);
      assert.ok(
        (lastRequest.tools ?? []).some((tool) => tool.function?.name === "ask_user_question"),
        "the native tool must remain registered after a cancel",
      );
      assert.deepEqual(session.projector.getSnapshot().pendingInteractions, []);

      const revocation = await session.bridge.admitSend({
        text: REVOKE_PROMPT,
        commandId: "acceptance-revoke",
        clientId: "acceptance",
        delivery: "startNow",
        streaming: false,
      });
      assert.equal(revocation.kind, "prompt");
      const revokedQuestion = await waitFor(
        "the question must be pending when the grant is revoked",
        () => session.projector.getSnapshot().pendingInteractions[0],
      );
      await rpc("plugins/revokeCapabilities", {
        pluginId,
        capabilities: ["ask"],
        protocolVersion: 1,
      });
      assert.deepEqual(session.ui.snapshot().pending, []);
      assert.deepEqual(session.projector.getSnapshot().pendingInteractions, []);
      assert.equal(
        session.ui.respond({ id: revokedQuestion.interactionId, confirmed: true }),
        false,
        "an answer after revocation cannot settle the old call",
      );
      await within(session.waitTurn(), 20_000, "the revoked ask must not hang the session");
      assert.ok(toolTexts().some((text) => text.includes("plugin_capability_revoked")));
    } finally {
      try {
        await hosted?.dispose();
      } finally {
        try {
          await protocol?.shutdown();
        } finally {
          protocol?.disposeProjections();
          provider.server.closeAllConnections();
          await new Promise((resolve) => provider.server.close(resolve));
        }
      }
    }
  },
);
