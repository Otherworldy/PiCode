/** Run with node packages/desktop/scripts/browser-fullscreen-agent-probe.mjs. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const script = fileURLToPath(import.meta.url);
const here = dirname(script);

if (!process.versions.electron) {
  const root = process.platform === "win32" ? "D:/tmp" : tmpdir();
  await mkdir(root, { recursive: true });
  const temp = await mkdtemp(join(root, "picode-fullscreen-agent-"));
  try {
    await symlink(join(here, "../../../node_modules"), join(temp, "node_modules"), "junction");
    const { build } = require("esbuild");
    const options = { bundle: true, external: ["electron"], platform: "node", target: "node22" };
    await Promise.all([
      build({
        ...options,
        external: ["electron", "ssh2", "undici", "node-forge", "yauzl", "node-pty"],
        stdin: {
          contents: `
            export { BrowserGuestManager } from "../src/main/browserView/browserGuestManager.ts";
            export { createBrowserWindow } from "../src/main/desktopWindowChrome.ts";
            export { initializeEmbeddedBrowserSession } from "../src/main/embeddedBrowserSession.ts";
            export { EMBEDDED_BROWSER_PARTITION } from "../src/main/browserDataManager.ts";
          `,
          resolveDir: here,
        },
        format: "esm",
        banner: {
          js: "import { createRequire as createProbeRequire } from 'node:module'; const require = createProbeRequire(import.meta.url);",
        },
        outfile: join(temp, "main/main.mjs"),
      }),
      build({
        ...options,
        format: "cjs",
        minify: true,
        keepNames: true,
        entryPoints: [join(here, "../src/preload/embeddedBrowserJavaScriptDialog.ts")],
        outfile: join(temp, "preload/embeddedBrowserJavaScriptDialog.cjs"),
      }),
    ]);
    const env = { ...process.env, PICODE_FULLSCREEN_AGENT_PROBE: temp };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(require("electron"), [script], { env, stdio: "inherit" });
    const deadline = setTimeout(() => child.kill(), 35_000);
    try {
      const [code] = await once(child, "exit");
      process.exitCode = code ?? 1;
      if (process.exitCode) {
        console.error(
          await readFile(join(temp, "error.txt"), "utf8").catch(() => "Electron timed out"),
        );
      }
    } finally {
      clearTimeout(deadline);
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
} else {
  void runElectronProbe();
}

const pages = {
  "/": `<!doctype html><input id="address" style="display:block;width:400px;margin-top:64px"><script>
    address.addEventListener('click', () => address.value = 'clicked');
  </script>`,
  "/blank": "<title>Provisional guest</title>",
  "/target": `<!doctype html><script>
    window.firstScreen = { readyState: document.readyState, enabled: document.fullscreenEnabled };
    window.firstRequest = document.documentElement.requestFullscreen().then(() => 'fulfilled', e => e.name);
  </script><iframe src="/frame" allowfullscreen></iframe>`,
  "/frame": `<!doctype html><script>
    function requestNative() {
      window.nativeRequest = { active: navigator.userActivation.isActive, enabled: document.fullscreenEnabled,
        native: Element.prototype.requestFullscreen.toString().includes('[native code]'), status: 'pending' };
      document.documentElement.requestFullscreen().then(
        () => nativeRequest.status = 'fulfilled', e => nativeRequest.status = e.name);
    }
  </script>`,
};

async function runElectronProbe() {
  const { app, session } = await import("electron");
  const temp = process.env.PICODE_FULLSCREEN_AGENT_PROBE;
  app.setPath("userData", join(temp, "profile"));
  const deadline = setTimeout(() => app.exit(1), 30_000);
  try {
    await app.whenReady();
    assert.equal(process.versions.electron, "41.0.3");
    const {
      BrowserGuestManager,
      createBrowserWindow,
      initializeEmbeddedBrowserSession,
      EMBEDDED_BROWSER_PARTITION,
    } = await import(pathToFileURL(join(temp, "main/main.mjs")).href);
    initializeEmbeddedBrowserSession();

    const server = createServer((req, res) => {
      const html = pages[new URL(req.url, "http://127.0.0.1").pathname];
      res.writeHead(html === undefined ? 404 : 200, { "content-type": "text/html; charset=utf-8" });
      res.end(html);
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const origin = `http://127.0.0.1:${server.address().port}`;
    process.env.ELECTRON_RENDERER_URL = origin;
    const hostPreload = join(temp, "host.cjs");
    await writeFile(hostPreload, "");
    const win = createBrowserWindow({
      iconPath: "",
      preloadPath: hostPreload,
      logger: { warn: console.error },
    });
    const host = (code) => win.webContents.executeJavaScript(code);
    const guests = new Map();
    const mounting = new Map();
    // Fixture stands in for the renderer's tab-open callback and guest registration.
    const manager = new BrowserGuestManager(undefined, undefined, undefined, (tabId, owner) => {
      if (!win.isDestroyed()) {
        const mounted = mount(tabId, owner);
        void mounted.catch(console.error);
        mounting.set(tabId, mounted);
      }
    });
    async function mount(tabId, owner) {
      const attached = once(win.webContents, "did-attach-webview");
      await host(`{
        const view = document.createElement('webview');
        view.id = ${JSON.stringify(tabId)};
        view.partition = ${JSON.stringify(EMBEDDED_BROWSER_PARTITION)};
        view.src = ${JSON.stringify(`${origin}/blank`)};
        view.style.cssText = 'width:640px;height:320px;display:block';
        document.body.append(view);
      }`);
      const [, guest] = await attached;
      assert.equal(guest.session, session.fromPartition(EMBEDDED_BROWSER_PARTITION));
      if (guest.getURL() !== `${origin}/blank` || guest.isLoading())
        await once(guest, "did-finish-load");
      guests.set(tabId, guest);
      assert.equal(manager.attachGuest(tabId, guest.id, { ...owner, active: true }).ok, true);
    }

    let nativeEntries = 0;
    let htmlEntries = 0;
    win.on("enter-full-screen", () => nativeEntries++);
    win.webContents.on("enter-html-full-screen", () => htmlEntries++);
    await once(win.webContents, "did-finish-load");
    win.show();
    await host("new Promise(requestAnimationFrame)");
    for (const clientMode of ["desktop-continuous", "web-remote-replayable"]) {
      const context = {
        browserId: `iab:${clientMode}`,
        browserGeneration: 1,
        windowId: win.id,
        workspaceKey: `fullscreen-probe:${clientMode}`,
        ...(clientMode === "web-remote-replayable" ? { remoteSessionId: "fixture-remote" } : {}),
        sessionId: `fullscreen-probe:${clientMode}`,
        turnId: "turn-1",
        clientMode,
      };
      const execute = (command) =>
        manager.execute({ ...context, requestId: `${clientMode}:${command.method}` }, command);
      const created = await execute({ method: "newTab" });
      assert.equal(created.ok, true, JSON.stringify(created));
      const { tabId } = created.tab;
      await mounting.get(tabId);
      const guest = guests.get(tabId);
      assert.equal(
        manager.getTabOwnerByWebContentsId(guest.id).remoteSessionId,
        context.remoteSessionId,
      );
      const url = `${origin}/target`;
      const result = await execute({ method: "navigate", tabId, url });
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(guest.getURL(), url);
      const page = (code, userGesture) => guest.executeJavaScript(code, userGesture);
      assert.deepEqual(await page("firstScreen"), { readyState: "loading", enabled: true });
      assert.equal(await page("firstRequest"), "TypeError");
      assert.equal(await page("document.fullscreenElement === null"), true);
      await assertHostAvailable();

      await page("frames[0].requestNative()", true);
      const native = await page("frames[0].nativeRequest");
      assert.deepEqual(native, { active: true, enabled: true, native: true, status: "pending" });
      await delay(250);
      assert.equal(await page("frames[0].nativeRequest.status"), "pending");
      assert.equal(await page("frames[0].document.fullscreenElement === null"), true);
      assert.equal(await page("document.fullscreenElement === null"), true);
      await assertHostAvailable();
      console.log(
        `PASS ${clientMode}: first-screen TypeError, native iframe pending after 250 ms, host input hit-test and focus passed`,
      );
    }

    async function assertHostAvailable() {
      assert.equal(win.isFullScreen(), false);
      assert.equal(nativeEntries, 0);
      assert.equal(htmlEntries, 0);
      assert.equal(await host("document.fullscreenElement === null"), true);
      const addressState = await host(`{
        const r = address.getBoundingClientRect();
        const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        address.focus();
        ({ hit: hit === address, focused: document.activeElement === address })
      }`);
      assert.deepEqual(addressState, { hit: true, focused: true });
    }

    clearTimeout(deadline);
    app.exit(0);
  } catch (error) {
    await writeFile(join(temp, "error.txt"), error.stack ?? String(error));
    clearTimeout(deadline);
    app.exit(1);
  }
}
