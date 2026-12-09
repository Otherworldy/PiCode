import { selectComposerEffort } from "./composer-picker-test-utils.mjs";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { _electron as electron } from "playwright-core";
const require = createRequire(import.meta.url);
const desktop = fileURLToPath(new URL("../", import.meta.url));
const webRoot = resolve(desktop, "../web/dist");
const root = await mkdtemp(
  join(process.platform === "win32" ? "D:/tmp" : tmpdir(), "picode-context-e2e-"),
);
const home = join(root, "profile"),
  settings = join(home, ".PiCode", "v2"),
  store = join(home, ".PiCode", "cli", "plugins");
const example = resolve(
    desktop,
    "../../apps/picode-cli/packages/plugin-sdk/examples/context-tickets",
  ),
  pluginId = "context-tickets@fixture";
const installPath = join(store, "cache", "fixture", "context-tickets", "1.0.0"),
  projects = ["project-alpha", "project-bravo"].map((n) => join(root, n));
const json = (p, v) => writeFile(p, JSON.stringify(v));
const evidenceMode=process.argv.includes("--field-evidence");
const fixtureProvider=evidenceMode?"anthropic":"context-fixture";
const modelCalls = [], offeredTools=[];
const provider = createServer(async (req, res) => {
  if (req.method !== "POST") {
    res.writeHead(404).end();
    return;
  }
  const parts = [];
  for await (const data of req) parts.push(data);
  const input = JSON.parse(Buffer.concat(parts).toString());
  modelCalls.push(input.messages);
  if(evidenceMode)offeredTools.push(input.tools?.map(t=>t.name)??[]);
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  const frame = (type, body) =>
    res.write("event: " + type + "\ndata: " + JSON.stringify({ type, ...body }) + "\n\n");
  frame("message_start", {
    message: {
      id: "fixture",
      role: "assistant",
      type: "message",
      model: "context-model",
      content: [],
      stop_reason: null,
      usage: { input_tokens: 8, output_tokens: 0 },
    },
  });
  const key=evidenceMode && JSON.stringify(input.messages.at(-1)?.content).match(/CAPTURE_(DESKTOP|PHONE|RACE|DISCONNECT|REVOKE|CANCEL|LEGACY_AFTER|LEGACY)/)?.[1];
  if(key && input.messages.at(-1)?.content?.[0]?.type!=="tool_result" && input.tools?.some(t=>t.name===(key.startsWith("LEGACY")?"legacy_evidence_question":"capture_evidence"))){
    frame("content_block_start",{index:0,content_block:{type:"tool_use",id:"call_"+key,name:key.startsWith("LEGACY")?"legacy_evidence_question":"capture_evidence",input:{}}});
    frame("content_block_delta",{index:0,delta:{type:"input_json_delta",partial_json:"{}"}});
    frame("content_block_stop",{index:0});frame("message_delta",{delta:{stop_reason:"tool_use"},usage:{output_tokens:6}});frame("message_stop",{});res.end();return;
  }
  frame("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
  frame("content_block_delta", { index: 0, delta: { type: "text_delta", text: input.output_config?.format?.type==="json_schema"?(JSON.stringify(input.messages).includes("bad object")?"{}":JSON.stringify({summary:"local finding"})):"Fixture answer" } });
  frame("content_block_stop", { index: 0 });
  frame("message_delta", { delta: { stop_reason: "end_turn" }, usage: { output_tokens: 4 } });
  frame("message_stop", {});
  res.end();
});
const waitListen = async (server, address) => {
  server.listen(0, address);
  await once(server, "listening");
  return server.address().port;
};
let app;
const logs = [];
try {
  const port = await waitListen(provider, "127.0.0.1");
  const fixture = join(root, "test-app");
  await Promise.all(
    [
      fixture,
      settings,
      installPath,
      join(home, ".pi", "agent"),
      ...projects.map((p) => join(p, ".PiCode")),
    ].map((p) => mkdir(p, { recursive: true })),
  );
  await Promise.all([
    cp(example, installPath, { recursive: true }),
    json(join(home, ".pi", "agent", "zcode-title-summary.json"), { enabled: false }),
    json(join(home, ".pi", "agent", "models.json"), {
      providers: {
        [fixtureProvider]: {
          api: "anthropic-messages",
          baseUrl: "http://127.0.0.1:" + port,
          apiKey: "fixture",
          models: [
            {
              id: "context-model",
              name: "Context",
              reasoning: false,
              input: evidenceMode?["text","image"]:["text"],
              contextWindow: 65536,
              maxTokens: 256,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            },
          ],
        },
      },
    }),
    json(join(store, "installed_plugins.json"), {
      version: 1,
      plugins: [
        {
          id: pluginId,
          name: "context-tickets",
          marketplace: "fixture",
          version: "1.0.0",
          scope: "user",
          installPath,
          installedAt: new Date(0).toISOString(),
          source: { source: "url", type: "zip" },
        },
      ],
    }),
    ...projects.map((p) =>
      json(join(p, ".PiCode", "config.json"), {
        plugins: { enabledPlugins: { [pluginId]: true } },
      }),
    ),
    json(join(settings, "setting.json"), {
      lastWorkspaceSession: projects.map((workspacePath) => ({
        kind: "local",
        workspacePath,
        workspacePurpose: "project",
      })),
      lastActiveTabIndex: 0,
    }),
    json(join(settings, "provider_config.json"), {
      schemaVersion: 1,
      config: {
        providerConfigRules: {
          providerRules: [
            {
              providerId: fixtureProvider,
              providerName: "Fixture",
              enabled: true,
              config: {
                group: "standard-personal",
                api: { type: "anthropic-messages", baseUrl: "http://127.0.0.1:" + port },
                access: { type: "api-key", apiKey: "fixture" },
                personalModelIds: ["context-model"],
              },
            },
          ],
        },
        modelConfigRules: { providerModelRules: [], manualProviderModelRules: [] },
        defaultModelSelection: {
          providerId: fixtureProvider,
          modelId: "context-model",
          options: { reasoningLevel: "off" },
        },
      },
    }),
    json(join(fixture, "package.json"), { name: "picode-context-e2e", main: "main.cjs" }),
    json(join(fixture, "fixture-paths.json"), { desktop, webRoot }),
    build({
      entryPoints: [
        fileURLToPath(new URL("./native-plugin-context-fixture/pair-main.cjs", import.meta.url)),
      ],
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
    PI_CODING_AGENT_DIR: join(home, ".pi", "agent"),
    ZCODE_DESKTOP_USER_DATA_DIR: join(root, "electron"),
    ZCODE_DESKTOP_APPLICATION_NAME: "PiCode Context E2E",
    ZCODE_DISABLE_FIXED_REMOTE_DEBUGGING_PORT: "1",
  };
  if(evidenceMode){
    // 缺失资产测试只删除这个临时 profile 自己写入的文件，不访问机器上的会话附件目录。
    const scratch=join(root,"fixture-temp");await mkdir(scratch,{recursive:true});
    Object.assign(env,{TEMP:scratch,TMP:scratch,TMPDIR:scratch});
  }
  delete env.ELECTRON_RUN_AS_NODE;
  const publicApis=process.argv.includes("--public-apis");
  let publicPluginId, fixtureCommit, evidence;
  if(evidenceMode){
    const {stageEvidence}=await import("../../../apps/picode-cli/packages/bootstrap/test/stage-field-evidence.mjs");
    evidence=await stageEvidence({root,storageRoot:store,workspacePath:projects[0]});
  }
  if(publicApis){
    const {stagePublicApiZip}=await import("../../../apps/picode-cli/packages/bootstrap/test/stage-public-api-zip.mjs");
    const { prepareReviewGit } = await import("./native-plugin-context-fixture/review-git.mjs");
    fixtureCommit = await prepareReviewGit(projects[0]);
    const {AutomationRepo}=await import("../../services/src/session/automationRepo.ts"),{AutomationService}=await import("../../services/src/session/automationService.ts");
    const repo=new AutomationRepo(join(settings,"tasks-index.sqlite"),5000);
    try{await new AutomationService(repo).create({workspacePath:projects[0],title:"Local review check",prompt:"Report fixture status only",modelSelection:{providerId:"context-fixture",modelId:"context-model",options:{reasoningLevel:"off"}},cronExpr:"0 0 1 1 *",recurring:true});}finally{repo.close();}
    publicPluginId=await stagePublicApiZip({root,storageRoot:store,workspacePath:projects[0],bundle:build});
  }
  const launch = () => electron.launch({
    executablePath: require("electron"),
    args: [fixture],
    env,
    timeout: 30_000,
  });
  app=await launch();
  const page = await app.firstWindow({ timeout: 20_000 });
  const observe = (p) => {
    p.on("console", (msg) => {
      if (["warning", "error"].includes(msg.type())) logs.push(msg.text().slice(0, 360));
    });
    p.on("pageerror", (e) => logs.push(e.message));
    p.setDefaultTimeout(12_000);
  };
  observe(page);
  const picker = (p) => p.getByTestId("composer-workspace-trigger");
  const input = (p) => p.locator('[contenteditable="true"][role="textbox"]:visible').first();
  const chips = (p) => p.getByTestId("plugin-mention-chips");
  async function switchProject(p, name) {
    await p.getByRole("menu").waitFor({ state: "hidden" });
    await picker(p).press("ArrowDown");
    await p.getByRole("menuitemcheckbox", { name: new RegExp(name) }).press("Enter");
    await p.getByRole("menu").waitFor({ state: "hidden" });
    await picker(p).filter({ hasText: name }).waitFor();
  }
  async function selectTicket(p) {
    const ed = input(p);
    await ed.press("End");
    await p.keyboard.insertText(" @42");
    await p.getByText("Ticket 42", { exact: true }).first().click();
    await chips(p).getByText("Ticket 42 · v2").waitFor();
  }
  async function prepare(p, body) {
    await picker(p).filter({ hasText: "project-alpha" }).waitFor();
    const ed = input(p);
    await ed.fill(body);
    await selectTicket(p);
    await chips(p).getByRole("button").click();
    await chips(p).waitFor({ state: "hidden" });
    await selectTicket(p);
    await switchProject(p, "project-bravo");
    assert.equal(await chips(p).count(), 0);
    assert.equal((await ed.innerText()).trim(), "");
    await switchProject(p, "project-alpha");
    await chips(p).getByText("Ticket 42 · v2").waitFor();
    assert.equal((await ed.innerText()).trim(), body);
  }
  const phone=async()=>{
    const probe=createServer();
    const pairPort=await waitListen(probe,"127.0.0.2");
    await new Promise(resolve=>probe.close(resolve));
    const pending=app.waitForEvent("window",{timeout:20_000});
    const pid=await app.evaluate((_electron,port)=>globalThis.openPairedFixture(port),pairPort);
    const page=await pending;observe(page);
    await page.getByRole("button",{name:/返回工作区|Back to workspace/i}).click();
    return {page,pid};
  };
  if(evidenceMode){
    const {verifyEvidence}=await import("./native-plugin-field-evidence-e2e.mjs");
    await verifyEvidence({desktop:page,phone,app,root,modelCalls,offeredTools,evidence,restart:async()=>{
      await app.close();app=await launch();const p=await app.firstWindow({timeout:20000});observe(p);return p;
    }});
  }else if(publicApis){
    const {verifyPublicApis}=await import("./native-plugin-public-api-e2e.mjs");
    const hostPids=await verifyPublicApis({desktop:page,phone,modelCalls,workspace:projects[0],fixtureCommit,settings,restart:async()=>{
      await app.close();app=await launch();const fresh=await app.firstWindow({timeout:20_000});
      observe(fresh);await fresh.getByTestId("composer-workspace-trigger").waitFor();return fresh;
    }});
    await app.close();app=undefined;
    for(const pid of hostPids) {
      assert.throws(() => process.kill(pid,0), {code:"ESRCH"}, "fixture Host must exit with its Electron owner");
    }
    const {verifyPublicApiBoundaries}=await import("../../../apps/picode-cli/packages/bootstrap/test/verify-public-api-boundaries.mjs");
    const before=modelCalls.length;
    await verifyPublicApiBoundaries({root,storageRoot:store,workspacePath:projects[0],env,pluginId:publicPluginId});
    assert.equal(modelCalls.length,before,"boundary checks must not run the model");
  }else{
  await prepare(page, "Desktop confirmed");
  const {page:web}=await phone();
  await prepare(web, "Phone confirmed");
  for (const [p, body] of [
    [page, "Desktop confirmed"],
    [web, "Phone confirmed"],
  ]) {
    const previous = modelCalls.length;
    const config = p.getByTestId("v4-model-config");
    if (!(await config.getAttribute("data-thought"))) {
      await selectComposerEffort(p, "off");
    }
    if (process.argv.includes("--diagnose"))
      console.log("Send controls:", await config.evaluate((n) => ({ ...n.dataset })));
    await p.getByTestId("v4-composer-send").click();
    await p.getByText("Fixture answer", { exact: true }).first().waitFor({ timeout: 30_000 });
    const matching = modelCalls
      .slice(previous)
      .flatMap((ms) =>
        ms.filter((m) => m.role === "user" && JSON.stringify(m.content).includes(body)),
      );
    assert.equal(matching.length, 1);
    const payload = JSON.stringify(matching[0].content);
    assert.equal(payload.split("Use the approved drawing.").length - 1, 1);
    assert.doesNotMatch(payload, /\[Plugin context|@42/u);
    assert.ok(
      !payload.includes(body === "Desktop confirmed" ? "Phone confirmed" : "Desktop confirmed"),
    );
  }
  console.log(
    "PASS desktop-continuous and authenticated web-remote-replayable: preview/remove, switch and restore, submit first input exactly once.",
  );
  }
} catch (e) {
  console.error(
    "Fixture requests:",
    modelCalls.map((ms) =>
      ms.map((m) => ({
        role: m.role,
        desktop: JSON.stringify(m.content).includes("Desktop confirmed"),
        phone: JSON.stringify(m.content).includes("Phone confirmed"),
        context: JSON.stringify(m.content).includes("Use the approved drawing."),
      })),
    ),
  );
  for (const p of app?.windows() ?? []) {
    const details = p.getByText(/^(展开详情|Show details)$/i);
    if (await details.count())
      await details
        .first()
        .click({ timeout: 1000 })
        .catch(() => {});
  }
  for (const p of app?.windows() ?? [])
    console.error(
      "Fixture UI:",
      (
        await p
          .locator("body")
          .innerText({ timeout: 2000 })
          .catch(() => "")
      ).slice(-1400),
    );
  console.error("Fixture diagnostics", logs.slice(-12));
  throw e;
} finally {
  await app?.close();
  provider.closeAllConnections();
  await new Promise((resolve) => provider.close(resolve));
  if (process.argv.includes("--diagnose")) console.log("Diagnostics root:", root);
  else await rm(root, { recursive: true, force: true, maxRetries: 5 });
}
