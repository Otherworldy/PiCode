import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const script = fileURLToPath(import.meta.url);

if (!process.versions.electron) {
  const root = process.platform === "win32" ? "D:/tmp" : tmpdir();
  await mkdir(root, { recursive: true });
  const temp = await mkdtemp(join(root, "picode-fullscreen-preload-"));
  try {
    const { build } = require("esbuild");
    const options = { bundle: true, external: ["electron"], format: "cjs", platform: "node" };
    await build({
      ...options,
      entryPoints: [join(dirname(script), "../src/preload/embeddedBrowserJavaScriptDialog.ts")],
      outfile: join(temp, "preload.cjs"),
      target: "node22",
      minify: true,
      keepNames: true,
    });
    await build({
      ...options,
      stdin: {
        contents:
          'export { EmbeddedBrowserFullscreenChannels, PlatformChannels } from "@picode/shared";',
        resolveDir: dirname(script),
      },
      outfile: join(temp, "channels.cjs"),
    });
    const env = { ...process.env, PICODE_FULLSCREEN_PRELOAD_PROBE: temp };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(require("electron"), [script], { env, stdio: "inherit" });
    const deadline = setTimeout(() => child.kill(), 40_000);
    try {
      const code = await new Promise((resolve, reject) => {
        child.once("error", reject);
        child.once("exit", resolve);
      });
      process.exitCode = code ?? 1;
      if (process.exitCode)
        console.error(
          await readFile(join(temp, "error.txt"), "utf8").catch(
            () => "Electron did not complete the probe",
          ),
        );
    } finally {
      clearTimeout(deadline);
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
} else {
  void runElectronProbe();
}

async function runElectronProbe() {
  const { app, BrowserWindow, ipcMain } = await import("electron");
  const { writeFile } = await import("node:fs/promises");
  const temp = process.env.PICODE_FULLSCREEN_PRELOAD_PROBE;
  app.setPath("userData", join(temp, "profile"));
  const deadline = setTimeout(() => app.exit(1), 35_000);
  try {
    await app.whenReady();
    assert.equal(process.versions.electron, "41.0.3");
    const { EmbeddedBrowserFullscreenChannels: channels, PlatformChannels } = require(
      join(temp, "channels.cjs"),
    );
    ipcMain.on(PlatformChannels.EmbeddedBrowserJavaScriptDialog, (event, payload) => {
      event.returnValue = { handled: true, value: payload.message === "fullscreen fixture" };
    });
    const server = createServer((request, response) => {
      if (request.url === "/denied") response.setHeader("Permissions-Policy", "fullscreen=()");
      response.setHeader("Content-Type", "text/html; charset=utf-8");
      response.end(`<!doctype html>
        <script>
          window.early = { enabled: document.fullscreenEnabled,
            asyncRequest: document.documentElement.requestFullscreen.constructor === (async () => {}).constructor,
            ipc: typeof window.require, dialog: confirm("fullscreen fixture") };
          window.firstRequest = document.documentElement.requestFullscreen().then(() => 'resolved', e => e.name);
          window.changes = [];
          document.addEventListener('fullscreenchange', e => changes.push([e.target.id ?? null, document.fullscreenElement?.id ?? null]));
        </script>
        <input id="focus"><div id="clip" style="overflow:hidden;transform:scale(.5);width:160px;height:100px">
          <div id="box" style="width:80px !important; height:40px; background:blue">fixture</div>
          <video id="media" muted playsinline style="width:70px"></video>
        </div>
        <div id="existing" popover="manual"></div>`);
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    const win = new BrowserWindow({
      show: false,
      webPreferences: { webviewTag: true, backgroundThrottling: false },
    });
    win.webContents.on("will-attach-webview", (_event, prefs) => {
      prefs.preload = join(temp, "preload.cjs");
      prefs.contextIsolation = true;
      prefs.nodeIntegration = false;
      prefs.nodeIntegrationInSubFrames = true;
      prefs.sandbox = true;
      prefs.disableDialogs = true;
      prefs.autoplayPolicy = "no-user-gesture-required";
    });
    const attached = new Promise((resolve) => {
      win.webContents.once("did-attach-webview", (_event, guest) => {
        guest.on("preload-error", (_event, _path, error) => console.error(error));
        guest.session.setPermissionRequestHandler((_contents, permission, callback) => {
          callback(permission !== "fullscreen");
        });
        guest.once("did-finish-load", () => resolve(guest));
      });
    });
    await win.loadURL(
      `data:text/html,${encodeURIComponent(`<!doctype html><webview style="width:640px;height:360px" src="${origin}/"></webview><script>
      window.states = [];
      document.querySelector('webview').addEventListener('ipc-message', e => {
        if (e.channel === ${JSON.stringify(channels.State)}) states.push(e.args[0]);
      });
    </script>`)}`,
    );
    const guest = await attached;
    const page = (code) => guest.executeJavaScript(code);
    const host = (code) => win.webContents.executeJavaScript(code);
    const waitFor = async (read, check, label) => {
      for (let i = 0; i < 100; i += 1) {
        const value = await read();
        if (check(value)) return value;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error(`Timed out waiting for ${label}`);
    };
    const send = (command) =>
      host(
        `document.querySelector('webview').send(${JSON.stringify(channels.Command)}, ${JSON.stringify(command)})`,
      );
    const state = () => host("window.states.at(-1)");
    const waitState = (generation, active) =>
      waitFor(
        state,
        (value) => value?.generation === generation && value.active === active,
        `generation ${generation}, active ${active}`,
      );
    const bind = async (generation, eligible = true) => {
      await send({ kind: "bind", generation, eligible });
      return waitState(generation, false);
    };
    const rejection = (expression) => page(`${expression}.then(() => 'resolved', e => e.name)`);
    const waitChanges = (count) =>
      waitFor(
        () => page("changes.length"),
        (value) => value === count,
        `${count} fullscreenchange events`,
      );
    const dimensions = await page("[innerWidth, innerHeight]");
    const enter = (id) =>
      page(`(async () => {
      const result = await ${id}.requestFullscreen();
      const r = ${id}.getBoundingClientRect();
      return [result === undefined, document.fullscreenElement === ${id}, r.x, r.y, r.width, r.height];
    })()`);

    assert.deepEqual(await page("early"), {
      enabled: true,
      asyncRequest: true,
      ipc: "undefined",
      dialog: true,
    });
    assert.equal(await page("firstRequest"), "TypeError");
    const { documentId } = await bind(1);
    assert.equal(typeof documentId, "string");
    assert.ok(documentId.length > 0);
    await page("document.querySelector('#focus').focus(); true");
    await page('box.style.top = "12px"; box.style.marginLeft = "4px"; true');
    assert.deepEqual(await enter("box"), [true, true, 0, 0, ...dimensions]);
    await waitState(1, true);
    await waitChanges(1);
    assert.deepEqual(await page("changes"), [["box", "box"]]);
    assert.equal(await page("document.activeElement.id"), "focus");
    assert.equal(await page("box.parentElement.id"), "clip");
    assert.equal(await host("document.fullscreenElement === null"), true);
    assert.equal(win.isFullScreen(), false);
    assert.equal(await rejection("media.requestFullscreen()"), "TypeError");
    await enter("box");
    await send({ kind: "exit", generation: 0, documentId });
    await send({ kind: "exit", generation: 1, documentId: "wrong" });
    await send({ kind: "bind", generation: 1, eligible: false });
    await send({ kind: "bind", generation: 1.5, eligible: false });
    assert.equal(await page("document.fullscreenElement === box"), true);
    await page(`box.addEventListener("beforetoggle", (event) => {
      if (event.newState === "closed") {
        window.reentrantRequest = media.requestFullscreen().then(() => "resolved", e => e.name);
      }
    }, { once: true });
    box.style.color = "red"; box.style.borderTopWidth = "3px"; true`);
    assert.equal(await rejection("document.exitFullscreen()"), "resolved");
    assert.equal(await page("reentrantRequest"), "TypeError");
    assert.deepEqual(await page("[box.style.color, box.style.top, box.style.marginLeft]"), [
      "red",
      "12px",
      "4px",
    ]);
    await waitChanges(2);
    await waitState(1, false);
    assert.equal(await rejection("document.exitFullscreen()"), "TypeError");
    assert.deepEqual(
      await page(
        "[box.style.width, box.style.getPropertyPriority('width'), box.hasAttribute('popover'), box.parentElement.id]",
      ),
      ["80px", "important", false, "clip"],
    );
    assert.equal(await rejection("document.createElement('div').requestFullscreen()"), "TypeError");
    assert.equal(await rejection("existing.requestFullscreen()"), "TypeError");

    await page(`(async () => {
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      setInterval(() => ctx.fillRect(0, 0, 100, 100), 20);
      media.srcObject = canvas.captureStream(30);
      await media.play();
    })()`);
    const start = await page("media.currentTime");
    assert.deepEqual(await enter("media"), [true, true, 0, 0, ...dimensions]);
    await waitChanges(3);
    await waitFor(
      () => page("media.currentTime"),
      (value) => value > start,
      "video playback",
    );
    guest.send(channels.Escape);
    await waitChanges(4);
    assert.deepEqual(await page("[media.paused, media.parentElement.id, media.style.width]"), [
      false,
      "clip",
      "70px",
    ]);

    await enter("box");
    await waitChanges(5);
    await page("box.remove(); true");
    await waitState(1, false);
    await waitChanges(6);
    assert.deepEqual(await page("changes.at(-1)"), [null, null]);
    await enter("media");
    await waitChanges(7);
    assert.equal((await bind(2, false)).documentId, documentId);
    await waitChanges(8);
    assert.equal(await rejection("media.requestFullscreen()"), "TypeError");
    await bind(3);
    await enter("media");
    await waitChanges(9);
    await bind(4);
    await waitChanges(10);
    await enter("media");
    await waitChanges(11);
    await send({ kind: "exit", generation: 4, documentId });
    await waitState(4, false);
    await waitChanges(12);
    assert.equal(await host("states.length"), 14);

    await enter("media");
    await waitState(4, true);
    await guest.loadURL(`${origin}/denied`);
    assert.deepEqual(await page("early"), {
      enabled: false,
      asyncRequest: true,
      ipc: "undefined",
      dialog: true,
    });
    assert.equal(await page("firstRequest"), "TypeError");
    assert.notEqual((await bind(5)).documentId, documentId);
    assert.equal(await rejection("box.requestFullscreen()"), "TypeError");
    console.log(
      "PASS: Electron guest preload fullscreen, media playback, policy, identity and cleanup",
    );
    clearTimeout(deadline);
    app.exit(0);
  } catch (error) {
    await writeFile(join(temp, "error.txt"), error.stack ?? String(error));
    clearTimeout(deadline);
    app.exit(1);
  }
}
