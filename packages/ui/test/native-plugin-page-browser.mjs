/* eslint-disable max-lines -- 浏览器回归按阶段顺序编排；具体的设置、选择与复制场景已经抽到 `native-plugin-page-browser/` 下的模块。 */
import assert from "node:assert/strict";
import { readFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { _electron as electron } from "playwright-core";
import {
  pageCss,
  pageHtml,
  pageScript,
} from "./native-plugin-page-browser/page-assets.mjs";
import {
  assertCopyTextDeniedBeforeConfirmation,
  assertCopyTextRevokedAfterConfirmation,
  assertCopyTextTrustedClick,
  assertCopyTextWithoutExecutor,
  assertDeferredClipboardSupport,
} from "./native-plugin-page-browser/copy-text-scenario.mjs";
import { runNativePluginPageNavigationScenario } from "./native-plugin-page-browser/navigation-scenario.mjs";
import { assertDocumentBoundSelectionReceipt } from "./native-plugin-page-browser/selection-scenario.mjs";
import {
  assertNativePluginPageLegacySettings,
  assertNativePluginPageSettingsReleased,
  assertNativePluginPageSettingsReleasedAfterNavigation,
  runNativePluginPageSettingsScenario,
} from "./native-plugin-page-browser/settings-scenario.mjs";

let phase = "bundle";
const watchdog = setTimeout(() => {
  console.error(
    `native plugin page browser regression exceeded 240 seconds (${phase})`,
  );
  process.exit(1);
}, 240_000);

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const tempRoot = process.platform === "win32" ? "D:/tmp" : "/tmp";
await mkdir(tempRoot, { recursive: true });
const output = await mkdtemp(join(tempRoot, "picode-native-page-"));

// 用真实实现生成服务端 CSP 头，避免测试自己手写一份会漂移的策略。
await build({
  bundle: true,
  entryPoints: [join(root, "packages/ui/src/native-plugin-page/domain/csp.ts")],
  format: "esm",
  logLevel: "warning",
  outfile: join(output, "csp.mjs"),
  platform: "neutral",
});
const { buildNativePluginPageCsp } = await import(
  pathToFileURL(join(output, "csp.mjs")).href
);

await build({
  alias: { "@": join(root, "packages/ui/src") },
  bundle: true,
  define: {
    "import.meta.env": '{"PROD":true,"DEV":false}',
    "process.env.NODE_ENV": '"production"',
  },
  entryPoints: [
    join(root, "packages/ui/test/native-plugin-page-browser/fixture.tsx"),
  ],
  format: "iife",
  jsx: "automatic",
  logLevel: "warning",
  outfile: join(output, "fixture.js"),
  platform: "browser",
});
const fixtureJs = await readFile(join(output, "fixture.js"));

const fixtureHtml =
  '<!doctype html><meta charset="utf-8"><div id="root"></div><script src="fixture.js"></script>';

/**
 * 宿主 origin 上的一份普通文档：页面把自己导航过来之后仍然不许读到宿主窗口。
 * 这里只记录自己在不透明 sandbox 里看到的边界事实，不做任何突破尝试。
 */
const probeHtml = `<!doctype html><meta charset="utf-8"><title>host probe</title><script>
window.__probe = {
  locationOrigin: location.origin,
  parentDomBlocked: (() => {
    try {
      void parent.document.title;
      return false;
    } catch {
      return true;
    }
  })(),
  parentScenarioBlocked: (() => {
    try {
      void parent.nativePluginPageScenario.ready.length;
      return false;
    } catch {
      return true;
    }
  })(),
  windowOrigin: String(window.origin),
};
parent.postMessage(
  {
    channel: "z".repeat(43),
    instanceId: "pg-e2e-2",
    protocol: "picode-native-plugin-page",
    type: "ready",
    version: 1,
  },
  "*",
);
</script>`;

function listen(handler) {
  const server = createServer(handler);
  return new Promise((done) => {
    server.listen(0, "127.0.0.1", () =>
      done({ origin: `http://127.0.0.1:${server.address().port}`, server }),
    );
  });
}

function send(response, status, contentType, body, headers = {}) {
  response.writeHead(status, {
    "Cache-Control": "no-store",
    "Content-Type": contentType,
    "X-Content-Type-Options": "nosniff",
    ...headers,
  });
  response.end(body);
}

/** 宿主应用：只交付夹具页面与自导航用的宿主文档，其它路径 404。 */
const app = await listen((request, response) => {
  const { pathname } = new URL(request.url ?? "/", "http://127.0.0.1");
  if (pathname === "/" || pathname === "/index.html") {
    send(response, 200, "text/html; charset=utf-8", fixtureHtml);
    return;
  }
  if (pathname === "/fixture.js") {
    send(response, 200, "text/javascript; charset=utf-8", fixtureJs);
    return;
  }
  if (pathname === "/sandbox-probe.html") {
    send(response, 200, "text/html; charset=utf-8", probeHtml);
    return;
  }
  send(response, 404, "text/plain", "not found");
});

/**
 * 插件页面：独立 origin，只交付「安装包内」的三个资源，其余 404。
 *
 * 帧只有 `allow-scripts`，因此是不透明 origin：`type="module"` 脚本按 CORS 取回，
 * 交付端必须回 `Access-Control-Allow-Origin: null`（只为本次令牌路径下的包资源回）。
 */
let frameOrigin = "";
const page = await listen((request, response) => {
  const { pathname } = new URL(request.url ?? "/", "http://127.0.0.1");
  const cspHeaders = {
    "Content-Security-Policy": buildNativePluginPageCsp({
      appOrigins: [app.origin],
      frameOrigin,
    }),
  };
  const match =
    /^\/page\/2\/pg-e2e-\d+\/[A-Za-z0-9_-]{43}\/(index\.html|page\.js|page\.css)$/.exec(
      pathname,
    );
  if (!match) {
    send(response, 404, "text/plain", "not found", cspHeaders);
    return;
  }
  // 只有本实例令牌路径下的包资源允许被不透明 origin 取回，别处连响应头都不放。
  const headers = { ...cspHeaders, "Access-Control-Allow-Origin": "null" };
  if (match[1] === "index.html") {
    send(response, 200, "text/html; charset=utf-8", pageHtml, headers);
    return;
  }
  if (match[1] === "page.js") {
    send(response, 200, "text/javascript; charset=utf-8", pageScript, headers);
    return;
  }
  send(response, 200, "text/css; charset=utf-8", pageCss, headers);
});
frameOrigin = page.origin;

/** 资源只按自己的 origin 交付：任何一方都不代发对方的路径。 */
phase = "delivery isolation";
const anyToken = "a".repeat(43);
const statusOf = async (url) => (await fetch(url)).status;
assert.equal(
  await statusOf(`${app.origin}/page/2/pg-e2e-1/${anyToken}/index.html`),
  404,
  "the app origin must not serve frame documents",
);
assert.equal(
  await statusOf(`${page.origin}/fixture.js`),
  404,
  "the frame origin must not serve app assets",
);
assert.equal(
  await statusOf(`${frameOrigin}/page/2/pg-e2e-1/${anyToken}/secret.json`),
  404,
  "the frame origin only serves registered page assets",
);

await writeFile(
  join(output, "main.cjs"),
  `const {app,BrowserWindow}=require('electron');\n` +
    `app.setPath("userData",${JSON.stringify(join(output, "profile"))});\n` +
    `app.whenReady().then(()=>{const win=new BrowserWindow({show:false,webPreferences:{contextIsolation:true,sandbox:true,backgroundThrottling:false}});` +
    `win.loadURL(${JSON.stringify(`${app.origin}/index.html?frame=${encodeURIComponent(frameOrigin)}`)});});`,
);

const tokenOf = (src) =>
  /\/page\/2\/pg-e2e-(\d+)\/([A-Za-z0-9_-]{43})\/index\.html$/.exec(src ?? "");
const frameOf = (window, token) =>
  window.frames().find((frame) => frame.url().includes(`/${token}/`));

const electronApp = await electron.launch({
  args: [join(output, "main.cjs")],
  env: Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => key !== "ELECTRON_RUN_AS_NODE",
    ),
  ),
  timeout: 30_000,
});

try {
  phase = "first window";
  const window = await electronApp.firstWindow({ timeout: 30_000 });
  window.setDefaultTimeout(20_000);
  const errors = [];
  const consoleMessages = [];
  window.on("pageerror", (error) => errors.push(error.message));
  window.on("console", (message) => consoleMessages.push(message.text()));

  phase = "mount";
  const iframe = window.locator('[data-testid="native-plugin-page-frame"]');
  await iframe.waitFor({ state: "attached" });
  assert.equal(await iframe.getAttribute("sandbox"), "allow-scripts");
  assert.equal(
    await iframe.getAttribute("srcdoc"),
    null,
    "no inline document fallback",
  );
  const firstSrc = await iframe.getAttribute("src");
  const firstToken = tokenOf(firstSrc)?.[2];
  assert.match(
    firstToken ?? "",
    /^[A-Za-z0-9_-]{43}$/,
    "per-instance channel token shape",
  );
  assert.equal(
    tokenOf(firstSrc)?.[1],
    "1",
    "the URL instance segment matches the binding",
  );
  assert.equal(
    new URL(firstSrc).origin,
    frameOrigin,
    "document comes from the isolated origin",
  );
  assert.equal(await iframe.getAttribute("data-instance-id"), "pg-e2e-1");

  phase = "handshake";
  await window.waitForFunction(
    () => window.nativePluginPageScenario.ready.length > 0,
  );
  assert.deepEqual(
    await window.evaluate(() => window.nativePluginPageScenario.ready),
    ["pg-e2e-1"],
  );
  assert.equal(
    await window.evaluate(() => window.nativePluginPageScenario.tokens.length),
    1,
  );

  phase = "isolation";
  const firstFrame = frameOf(window, firstToken);
  assert.ok(firstFrame, "the isolated document runs in its own frame");
  const facts = await firstFrame.evaluate(() => ({
    blockedParentDom: window.__parentDomBlocked,
    blockedParentStorage: window.__parentStorageBlocked,
    channel: window.__page.channel,
    globals: window.__hostGlobals,
    inlineRan: window.__inlineRan,
    instanceId: window.__page.instanceId,
    origins: window.__frameOrigins,
  }));
  assert.deepEqual(facts.globals, {
    process: "undefined",
    require: "undefined",
    zcode: "undefined",
  });
  assert.equal(
    facts.origins.window,
    "null",
    "the frame runs under an opaque origin",
  );
  assert.equal(
    facts.origins.location,
    frameOrigin,
    "the document is still delivered by the isolated origin",
  );
  assert.equal(facts.blockedParentDom, true, "page cannot read the host DOM");
  assert.equal(
    facts.blockedParentStorage,
    true,
    "page cannot read host storage",
  );
  assert.equal(facts.inlineRan, undefined, "CSP blocks inline scripts");
  assert.equal(
    facts.channel,
    firstToken,
    "page reads the token from its own URL",
  );
  assert.equal(facts.instanceId, "pg-e2e-1");
  await window.waitForFunction(
    () => window.nativePluginPageScenario.resizes.length > 0,
  );
  assert.deepEqual(
    await firstFrame.evaluate(() => ({ fetchState: window.__fetchState })),
    { fetchState: "blocked" },
    "CSP blocks network requests",
  );
  assert.ok(
    consoleMessages.some((text) => /Content Security Policy/i.test(text)),
    "CSP violations are reported to the console",
  );

  phase = "settings handshake";
  await runNativePluginPageSettingsScenario(window, firstFrame);

  phase = "document-bound file selection receipt";
  await assertDocumentBoundSelectionReceipt(firstFrame);

  phase = "copy-text endpoint";
  await assertCopyTextDeniedBeforeConfirmation({
    frame: firstFrame,
    page: window,
    token: firstToken,
  });
  await assertCopyTextTrustedClick({
    frame: firstFrame,
    page: window,
    token: firstToken,
  });
  phase = "copy-text revocation after the confirmation bar";
  await assertCopyTextRevokedAfterConfirmation({
    frame: firstFrame,
    page: window,
    token: firstToken,
  });
  phase = "deferred clipboard in the real engine";
  const clipboardFacts = await assertDeferredClipboardSupport({
    electronApp,
    page: window,
  });
  console.log(
    clipboardFacts.wrote
      ? `deferred ClipboardItem resolved and navigator.clipboard.write reached the OS clipboard (${clipboardFacts.clipboardItem}/${clipboardFacts.clipboardWrite}, secureContext=${clipboardFacts.secureContext})`
      : `real clipboard write rejected (${clipboardFacts.error}); deferred representations still resolved`,
  );
  phase = clipboardFacts.wrote
    ? "after real clipboard"
    : "after clipboard probe";
  phase = "forged sender";
  // 宿主窗口即使拿到真实令牌也不是本次 iframe 窗口，来源校验先拒。
  await window.evaluate((token) => {
    window.postMessage(
      {
        channel: token,
        instanceId: "pg-e2e-1",
        protocol: "picode-native-plugin-page",
        type: "ready",
        version: 1,
      },
      "*",
    );
  }, firstToken);
  await window.waitForFunction(() =>
    window.nativePluginPageScenario.rejected.includes("sender-mismatch"),
  );

  phase = "rerender";
  await window.evaluate(() => window.nativePluginPageScenario.rerender());
  await firstFrame.evaluate(() =>
    window.__page.send({ height: 321, type: "resize" }),
  );
  await window.waitForFunction(() =>
    window.nativePluginPageScenario.resizes.includes(321),
  );
  assert.deepEqual(
    await window.evaluate(() => window.nativePluginPageScenario.ready),
    ["pg-e2e-1"],
  );

  phase = "forged token";
  await firstFrame.evaluate(() =>
    window.__page.send({ channel: "z".repeat(43), type: "resize" }),
  );
  await window.waitForFunction(() =>
    window.nativePluginPageScenario.rejected.includes("channel-mismatch"),
  );

  phase = "page close";
  await firstFrame.evaluate(() =>
    window.__page.send({ reason: "user", type: "close" }),
  );
  await window.waitForFunction(
    () => window.nativePluginPageScenario.closeReasons.length === 1,
  );
  phase = "settings release";
  await assertNativePluginPageSettingsReleased(window);
  const resizesBefore = await window.evaluate(
    () => window.nativePluginPageScenario.resizes.length,
  );
  await firstFrame.evaluate(() => window.__page.send({ type: "ready" }));
  await window.waitForFunction(() =>
    window.nativePluginPageScenario.rejected.includes("channel-closed"),
  );
  assert.equal(
    await window.evaluate(() => window.nativePluginPageScenario.resizes.length),
    resizesBefore,
    "a closed channel drops late frames",
  );

  phase = "stale token";
  await window.evaluate(() => window.nativePluginPageScenario.remount());
  await window.waitForFunction(
    () => window.nativePluginPageScenario.ready.length === 2,
  );
  const secondSrc = await iframe.getAttribute("src");
  const secondToken = tokenOf(secondSrc)?.[2];
  assert.match(
    secondToken ?? "",
    /^[A-Za-z0-9_-]{43}$/,
    "per-instance channel token shape",
  );
  assert.notEqual(
    secondToken,
    firstToken,
    "each instance gets a fresh channel token",
  );
  assert.equal(
    tokenOf(secondSrc)?.[1],
    "2",
    "the URL instance segment follows the remount",
  );
  assert.equal(await iframe.getAttribute("data-instance-id"), "pg-e2e-2");
  const secondFrame = frameOf(window, secondToken);
  assert.ok(secondFrame, "the next instance gets its own frame");
  const rejectedBeforeStale = await window.evaluate(
    () => window.nativePluginPageScenario.rejected.length,
  );
  await secondFrame.evaluate((token) => {
    window.parent.postMessage(
      {
        channel: token,
        instanceId: "pg-e2e-1",
        protocol: "picode-native-plugin-page",
        type: "ready",
        version: 1,
      },
      "*",
    );
  }, firstToken);
  await window.waitForFunction(
    (before) => window.nativePluginPageScenario.rejected.length > before,
    rejectedBeforeStale,
  );
  assert.equal(
    await window.evaluate(() =>
      window.nativePluginPageScenario.rejected.at(-1),
    ),
    "channel-mismatch",
    "the previous instance token does not open the new channel",
  );
  assert.deepEqual(await secondFrame.evaluate(() => window.__hostGlobals), {
    process: "undefined",
    require: "undefined",
    zcode: "undefined",
  });

  phase = "copy-text without an executor";
  await assertCopyTextWithoutExecutor({ frame: secondFrame, page: window });
  phase = "legacy settings";
  await assertNativePluginPageLegacySettings(window, secondFrame);

  phase = "self navigation";
  // 页面把自己导航到宿主 origin 的文档：不透明 sandbox 下仍是跨源，且拿不到本次令牌。
  const rejectedBefore = await window.evaluate(
    () => window.nativePluginPageScenario.rejected.length,
  );
  await secondFrame.evaluate((href) => {
    window.location.href = href;
  }, `${app.origin}/sandbox-probe.html`);
  await secondFrame.waitForURL(`${app.origin}/sandbox-probe.html`, {
    timeout: 20_000,
  });
  assert.deepEqual(
    await secondFrame.evaluate(() => window.__probe),
    {
      locationOrigin: app.origin,
      parentDomBlocked: true,
      parentScenarioBlocked: true,
      windowOrigin: "null",
    },
    "the host document inside the sandboxed frame cannot reach the host window",
  );
  await window.waitForFunction(
    (expected) => window.nativePluginPageScenario.rejected.length === expected,
    rejectedBefore + 1,
  );
  assert.equal(
    await window.evaluate(() =>
      window.nativePluginPageScenario.rejected.at(-1),
    ),
    "channel-mismatch",
    "a self-navigated document cannot reach the instance channel",
  );
  assert.equal(
    await window.evaluate(() => window.nativePluginPageScenario.ready.length),
    2,
    "self-navigation does not admit a new page instance",
  );

  phase = "settings lease after self navigation";
  await window.evaluate(() => window.nativePluginPageScenario.remount());
  await window.waitForFunction(
    () => window.nativePluginPageScenario.settingsActive === 1,
  );
  const thirdToken = tokenOf(await iframe.getAttribute("src"))?.[2];
  const thirdFrame = frameOf(window, thirdToken);
  assert.ok(thirdFrame);
  await assertNativePluginPageSettingsReleasedAfterNavigation(
    window,
    thirdFrame,
  );
  assert.deepEqual(
    errors,
    [],
    "the isolated page host must not raise renderer errors",
  );
  phase = "navigation launcher";
  await runNativePluginPageNavigationScenario(window);
  console.log(
    "Native plugin page browser regression passed (opaque sandbox + verified channel + port settings + trusted copy-text + self-navigation isolation + navigation launcher)",
  );
} finally {
  clearTimeout(watchdog);
  await Promise.race([
    electronApp.close(),
    new Promise((done) =>
      setTimeout(() => {
        electronApp.process().kill();
        done();
      }, 5_000).unref(),
    ),
  ]);
  await Promise.all([
    new Promise((done) => app.server.close(done)),
    new Promise((done) => page.server.close(done)),
  ]);
  await rm(output, { force: true, recursive: true });
}
