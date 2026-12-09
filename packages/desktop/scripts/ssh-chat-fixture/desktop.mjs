import { once } from "node:events";
import { createServer } from "node:http";
import { mkdir, writeFile, copyFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { _electron as electron } from "playwright-core";
import { tsImport } from "tsx/esm/api";
const { buildRemoteWorkspaceIdentity } = await tsImport("@picode/shared", import.meta.url);

const desktop = fileURLToPath(new URL("../../", import.meta.url));
const preload = fileURLToPath(new URL("ssh-preload.cjs", import.meta.url));
export async function launchDesktop({ root, project, remoteRoot, alias, mode, port, sshConfig }) {
  const home = join(root, "profile"),
    appDir = join(root, "app"),
    settings = join(home, ".PiCode", "v2"),
    agent = join(home, ".pi", "agent");
  const config = join(root, "fixture.json");
  await Promise.all(
    [settings, agent, appDir, join(home, ".PiCode", "workspace", "default")].map((p) =>
      mkdir(p, { recursive: true }),
    ),
  );
  const requests = [];
  const server = createServer(async (req, res) => {
    if (req.method !== "POST") return res.writeHead(404).end();
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const { messages = [] } = JSON.parse(Buffer.concat(chunks).toString());
    const last = messages.at(-1)?.content;
    const label = JSON.stringify(last ?? "").match(/SSH-CHAT-(MIXED|FOLLOWUP|RETRY)/u)?.[0];
    if (label) requests.push({ label, last });
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const frame = (type, data) =>
      res.write("event: " + type + "\ndata: " + JSON.stringify({ type, ...data }) + "\n\n");
    frame("message_start", {
      message: {
        id: "response-" + requests.length,
        type: "message",
        role: "assistant",
        model: "unit-model",
        content: [],
        stop_reason: null,
        usage: { input_tokens: 10, output_tokens: 0 },
      },
    });
    frame("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
    frame("content_block_delta", {
      index: 0,
      delta: { type: "text_delta", text: "Received " + (label ?? "context") },
    });
    frame("content_block_stop", { index: 0 });
    frame("message_delta", { delta: { stop_reason: "end_turn" }, usage: { output_tokens: 8 } });
    frame("message_stop", {});
    res.end();
  });
  let app;
  const close = async () => {
    try {
      if (app) await app.close();
    } finally {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    }
  };
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const url = "http://127.0.0.1:" + server.address().port,
      model = "unit-model";
    const json = (path, obj) => writeFile(path, JSON.stringify(obj));
    const target = {
      kind: "ssh",
      host: "127.0.0.1",
      port,
      username: "fixture",
      sshConfigAlias: alias,
    };
    const workspaceIdentity = buildRemoteWorkspaceIdentity(project, target);
    await Promise.all([
      json(config, {
        root,
        desktop,
        preload,
        mode,
        remoteRoot,
        project,
        alias,
        sshConfig,
        node: process.execPath,
      }),
      json(join(appDir, "package.json"), { name: "picode-ssh-chat-e2e", main: "main.cjs" }),
      copyFile(new URL("main.cjs", import.meta.url), join(appDir, "main.cjs")),
      json(join(settings, "setting.json"), {
        lastActiveTabIndex: 0,
        lastWorkspaceSession: [
          {
            kind: "remote",
            workspacePath: project,
            lastOpenedAt: Date.now(),
            lastConnectionStatus: "connected",
            workspaceIdentity,
            target,
          },
        ],
      }),
      json(join(settings, "provider_config.json"), {
        schemaVersion: 1,
        config: {
          providerConfigRules: {
            providerRules: [
              {
                providerId: "anthropic",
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
            providerId: "anthropic",
            modelId: model,
            options: { reasoningLevel: "off" },
          },
        },
      }),
      json(join(agent, "models.json"), {
        providers: {
          anthropic: {
            api: "anthropic-messages",
            baseUrl: url,
            apiKey: "fixture",
            models: [
              {
                id: model,
                name: "Fixture",
                reasoning: false,
                input: ["text", "image"],
                contextWindow: 100000,
                maxTokens: 256,
                cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
              },
            ],
          },
        },
      }),
      json(join(agent, "zcode-title-summary.json"), { enabled: false }),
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
      ZCODE_DISABLE_FIXED_REMOTE_DEBUGGING_PORT: "1",
      ZCODE_DESKTOP_APPLICATION_NAME: "PiCode SSH fixture",
      PICODE_SSH_E2E_CONFIG: config,
    };
    delete env.ELECTRON_RUN_AS_NODE;
    app = await electron.launch({
      executablePath: createRequire(import.meta.url)("electron"),
      args: [appDir],
      env,
      timeout: 35000,
    });
    const page = await app.firstWindow({ timeout: 30000 });
    page.setDefaultTimeout(15000);
    return { page, app, requests, config, close };
  } catch (e) {
    await close();
    throw e;
  }
}
