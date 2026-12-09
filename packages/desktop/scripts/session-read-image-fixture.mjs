// Isolated Desktop + paired Web fixture. Only the local model response is synthetic;
// the Read calls, session history, file services and pairing use the built application.
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { _electron as electron } from "playwright-core";

const desktop = fileURLToPath(new URL("../", import.meta.url));
const marker = "Read thumbnail fixture";
export const answer = "Thumbnail fixture finished";
export const coverPath = "read-assets/cover.png";
export const filenames = [
  coverPath,
  ...Array.from({ length: 31 }, (_, i) => "history-" + (i + 1) + ".png"),
];

async function listen(server, host) {
  server.listen(0, host);
  await once(server, "listening");
  return server.address().port;
}

export async function launchReadFixture() {
  const root = await mkdtemp(
    join(process.platform === "win32" ? "D:/tmp" : tmpdir(), "picode-read-image-"),
  );
  const home = join(root, "profile"),
    project = join(root, "pictures");
  const settings = join(home, ".PiCode", "v2"),
    agent = join(home, ".pi", "agent");
  const fixture = join(root, "test-app");
  const counters = { calls: 0, reads: 0, results: 0 };
  const provider = createServer(async (req, res) => {
    if (req.method !== "POST") return res.writeHead(404).end();
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const { messages = [], tools = [] } = JSON.parse(Buffer.concat(chunks).toString());
    const last = messages.at(-1)?.content;
    if (Array.isArray(last))
      counters.results += last.filter((x) => x.type === "tool_result" && !x.is_error).length;
    const readTool = tools.find((tool) => tool.name?.toLowerCase() === "read");
    const shouldRead = !counters.reads && JSON.stringify(last ?? "").includes(marker) && readTool;
    counters.calls++;
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const frame = (type, fields) =>
      res.write("event: " + type + "\ndata: " + JSON.stringify({ type, ...fields }) + "\n\n");
    frame("message_start", {
      message: {
        id: "fixture-" + counters.calls,
        type: "message",
        role: "assistant",
        model: "context-model",
        content: [],
        stop_reason: null,
        usage: { input_tokens: 8, output_tokens: 0 },
      },
    });
    if (shouldRead) {
      filenames.forEach((name, index) => {
        counters.reads++;
        frame("content_block_start", {
          index,
          content_block: {
            type: "tool_use",
            id: "fixture_read_" + index,
            name: readTool.name,
            input: {},
          },
        });
        frame("content_block_delta", {
          index,
          delta: {
            type: "input_json_delta",
            partial_json: JSON.stringify({ path: index ? join(project, name) : name }),
          },
        });
        frame("content_block_stop", { index });
      });
    } else {
      frame("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
      frame("content_block_delta", { index: 0, delta: { type: "text_delta", text: answer } });
      frame("content_block_stop", { index: 0 });
    }
    frame("message_delta", {
      delta: { stop_reason: shouldRead ? "tool_use" : "end_turn" },
      usage: { output_tokens: 8 },
    });
    frame("message_stop", {});
    res.end();
  });
  let app;
  const close = async () => {
    try {
      if (app) await app.close();
    } finally {
      if (provider.listening)
        await new Promise((resolve) => {
          provider.close(resolve);
          provider.closeAllConnections();
        });
      await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 });
    }
  };
  try {
    const port = await listen(provider, "127.0.0.1");
    const url = "http://127.0.0.1:" + port,
      id = "anthropic",
      model = "context-model";
    await Promise.all(
      [settings, agent, fixture, join(project, "read-assets")].map((path) =>
        mkdir(path, { recursive: true }),
      ),
    );
    const json = (path, value) => writeFile(path, JSON.stringify(value));
    await Promise.all([
      json(join(settings, "setting.json"), {
        lastWorkspaceSession: [
          { kind: "local", workspacePath: project, workspacePurpose: "project" },
        ],
        lastActiveTabIndex: 0,
      }),
      json(join(settings, "provider_config.json"), {
        schemaVersion: 1,
        config: {
          providerConfigRules: {
            providerRules: [
              {
                providerId: id,
                providerName: "Fixture",
                enabled: true,
                config: {
                  group: "standard-personal",
                  api: { type: "anthropic-messages", baseUrl: url },
                  access: { type: "api-key", apiKey: "fixture" },
                  personalModelIds: [model],
                },
              },
            ],
          },
          modelConfigRules: { providerModelRules: [], manualProviderModelRules: [] },
          defaultModelSelection: {
            providerId: id,
            modelId: model,
            options: { reasoningLevel: "off" },
          },
        },
      }),
      json(join(agent, "zcode-title-summary.json"), { enabled: false }),
      json(join(agent, "models.json"), {
        providers: {
          [id]: {
            api: "anthropic-messages",
            baseUrl: url,
            apiKey: "fixture",
            models: [
              {
                id: model,
                name: "Fixture",
                reasoning: false,
                input: ["text", "image"],
                contextWindow: 65536,
                maxTokens: 4096,
                cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
              },
            ],
          },
        },
      }),
      json(join(fixture, "package.json"), { name: "picode-read-fixture", main: "main.cjs" }),
      json(join(fixture, "fixture-paths.json"), {
        desktop,
        webRoot: resolve(desktop, "../web/dist"),
      }),
      build({
        entryPoints: [join(desktop, "scripts/native-plugin-context-fixture/pair-main.cjs")],
        outfile: join(fixture, "main.cjs"),
        bundle: true,
        platform: "node",
        format: "cjs",
        external: ["electron", "bufferutil", "utf-8-validate"],
        logLevel: "silent",
      }),
    ]);
    const env = {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      ZCODE_DESKTOP_HOME_DIR: home,
      ZCODE_DATA_BASE_DIR: home,
      ZCODE_STORAGE_DIR: join(home, ".PiCode", "cli"),
      PI_CODING_AGENT_DIR: agent,
      ZCODE_DESKTOP_USER_DATA_DIR: join(root, "electron"),
      ZCODE_DESKTOP_APPLICATION_NAME: "PiCode Read E2E",
      ZCODE_DISABLE_FIXED_REMOTE_DEBUGGING_PORT: "1",
    };
    delete env.ELECTRON_RUN_AS_NODE;
    app = await electron.launch({
      executablePath: createRequire(import.meta.url)("electron"),
      args: [fixture],
      env,
      timeout: 30_000,
    });
    const page = await app.firstWindow({ timeout: 25_000 });
    page.setDefaultTimeout(15_000);
    async function pair() {
      const probe = createServer();
      const port = await listen(probe, "127.0.0.2");
      await new Promise((resolve) => probe.close(resolve));
      const opened = app.waitForEvent("window", { timeout: 20_000 });
      const hostPid = await app.evaluate(
        (_electron, port) => globalThis.openPairedFixture(port),
        port,
      );
      const phone = await opened;
      phone.setDefaultTimeout(15_000);
      await phone.getByRole("button", { name: /返回工作区|Back to workspace/i }).click();
      return { phone, hostPid };
    }
    return { page, project, marker, counters, pair, close };
  } catch (error) {
    await close();
    throw error;
  }
}
