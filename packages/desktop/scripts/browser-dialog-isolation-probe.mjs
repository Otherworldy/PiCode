/** Real Electron regression: node packages/desktop/scripts/browser-dialog-isolation-probe.mjs */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { appendFile, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const here = dirname(fileURLToPath(import.meta.url));

if (!process.versions.electron) {
  const tempRoot = process.platform === "win32" ? "D:/tmp" : tmpdir();
  await mkdir(tempRoot, { recursive: true });
  const temp = await mkdtemp(join(tempRoot, "picode-browser-dialog-"));
  try {
    const { build } = require("esbuild");
    await build({
      stdin: {
        contents:
          'export { BrowserGuestManager } from "../src/main/browserView/browserGuestManager.ts";\n' +
          'export { EmbeddedBrowserJavaScriptDialogController } from "../src/main/embeddedBrowserJavaScriptDialog.ts";\n' +
          'export { PlatformChannels } from "@picode/shared";',
        resolveDir: here,
      },
      bundle: true,
      external: ["electron"],
      format: "esm",
      banner: {
        js: "import { createRequire as createProbeRequire } from 'node:module'; const require = createProbeRequire(import.meta.url);",
      },
      platform: "node",
      outfile: join(temp, "main.mjs"),
    });
    await build({
      entryPoints: [join(here, "../src/preload/embeddedBrowserJavaScriptDialog.ts")],
      bundle: true,
      external: ["electron"],
      format: "cjs",
      platform: "node",
      outfile: join(temp, "preload.cjs"),
    });
    const env = { ...process.env, PICODE_DIALOG_PROBE_DIR: temp };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(require("electron"), [fileURLToPath(import.meta.url)], {
      env,
      stdio: "inherit",
    });
    const deadline = setTimeout(() => child.kill(), 40_000);
    const code = await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", (exitCode) => resolve(exitCode ?? 1));
    }).finally(() => clearTimeout(deadline));
    if (code !== 0)
      console.error(
        await readFile(join(temp, "probe.log"), "utf8").catch(() => "No Electron trace"),
      );
    process.exitCode = code;
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
} else {
  void runElectronProbe();
}

async function runElectronProbe() {
  const { app, BrowserWindow, dialog, ipcMain } = await import("electron");
  const temp = process.env.PICODE_DIALOG_PROBE_DIR;
  const trace = (message) => appendFile(join(temp, "probe.log"), `${message}\n`);
  await trace("Electron started");
  app.setPath("userData", join(temp, "profile"));
  const deadline = setTimeout(() => app.exit(1), 30_000);
  try {
    await app.whenReady();
    await trace("App ready");
    const { BrowserGuestManager, EmbeddedBrowserJavaScriptDialogController, PlatformChannels } =
      await import(pathToFileURL(join(temp, "main.mjs")).href);
    await trace("Production modules imported");
    let nativeDialogs = 0;
    dialog.showMessageBoxSync = () => {
      nativeDialogs += 1;
      return 0;
    };
    dialog.showMessageBox = async () => {
      nativeDialogs += 1;
      return { response: 0, checkboxChecked: false };
    };
    const win = new BrowserWindow({
      show: false,
      webPreferences: { webviewTag: true, contextIsolation: false, nodeIntegration: true },
    });
    win.webContents.on("will-attach-webview", (_event, preferences) => {
      preferences.preload = join(temp, "preload.cjs");
      preferences.contextIsolation = true;
      preferences.nodeIntegration = false;
      preferences.nodeIntegrationInSubFrames = true;
      preferences.sandbox = true;
      preferences.disableDialogs = true;
    });
    const attached = new Promise((resolve) => {
      win.webContents.once("did-attach-webview", (_event, guest) => resolve(guest));
    });
    await trace("Loading host webview");
    await win.loadURL(
      `data:text/html,${encodeURIComponent('<webview src="data:text/html,<h1>dialog fixture</h1>"></webview>')}`,
    );
    await trace("Host loaded");
    let guest = await attached;
    await trace(`Guest attached id=${guest.id}`);
    if (guest.isLoading()) await new Promise((resolve) => guest.once("did-stop-loading", resolve));
    await trace("Guest loaded");
    const manual = new EmbeddedBrowserJavaScriptDialogController({
      iconPath: "",
      getLocale: () => "en-US",
      logger: { warn: (...args) => console.error(...args) },
    });
    const manager = new BrowserGuestManager(undefined, undefined, undefined, (tabId, owner) => {
      // 重绑 fixture 会先销毁旧 guest，再显式登记替代 webview。
      if (guest.isDestroyed()) return;
      assert.equal(manager.attachGuest(tabId, guest.id, owner).ok, true);
      manual.bindGuest(tabId, guest.id, win.id);
    });
    ipcMain.on(PlatformChannels.EmbeddedBrowserJavaScriptDialog, (event, payload) => {
      if (!manager.getTabOwnerByWebContentsId(event.sender.id)) {
        event.returnValue = { handled: true, value: false };
        return;
      }
      if (
        manager.handleJavaScriptDialogRequest(event.sender.id, payload, (result) => {
          event.returnValue = result;
        })
      ) {
        return;
      }
      event.returnValue = manual.handleDialogRequest(
        event.sender.id,
        event.senderFrame.url,
        payload,
      );
    });
    const context = {
      requestId: "dialog-probe",
      browserId: "iab:dialog-probe",
      browserGeneration: 1,
      windowId: win.id,
      workspaceKey: "dialog-probe",
      sessionId: "dialog-probe",
      turnId: "turn-1",
      clientMode: "desktop-continuous",
    };
    await trace("Creating controlled tab");
    const created = await manager.execute(context, { method: "newTab" });
    await trace(`Controlled tab result: ${JSON.stringify(created)}`);
    assert.equal(created.ok, true);
    const tabId = created.tab.tabId;
    assert.equal(typeof tabId, "string");
    const command = (value) => manager.execute(context, { tabId, ...value });
    const waitForDialog = async (message) => {
      const until = Date.now() + 5_000;
      do {
        const result = await command({ method: "getDialog" });
        if (result.dialog?.message === message) return result.dialog;
        await new Promise((resolve) => setTimeout(resolve, 10));
      } while (Date.now() < until);
      throw new Error(`Dialog not received: ${message}`);
    };
    // 真实导航的首屏脚本早于 DOM ready，仍必须由已登记的 guest owner 接管。
    let firstNavigationCompleted = false;
    const firstNavigation = guest.loadURL(
      `data:text/html;charset=utf-8,${encodeURIComponent("<script>alert('first-screen'); window.firstScreenReady = true;</script><body>dialog fixture</body>")}`,
    );
    void firstNavigation.then(() => {
      firstNavigationCompleted = true;
    });
    assert.deepEqual(await waitForDialog("first-screen"), {
      type: "alert",
      message: "first-screen",
    });
    assert.equal(firstNavigationCompleted, false);
    assert.equal(nativeDialogs, 0);
    await command({ method: "handleDialog", accept: true });
    await firstNavigation;
    assert.equal(await guest.executeJavaScript("window.firstScreenReady"), true);
    await trace("First-screen script passed");

    // 工具命令空隙的 CDP 已释放，页面错误仍必须留在工具边界内。
    if (guest.debugger.isAttached()) guest.debugger.detach();
    const stack =
      "TypeError: window.WXWASMSDK.WX_SyncFunction_t is not a function\n at fixture.wasm";
    let resumed = false;
    await trace("Opening isolated alert");
    const alertResult = guest.executeJavaScript(`alert(${JSON.stringify(stack)}); 'resumed'`);
    void alertResult.then(() => {
      resumed = true;
    });
    assert.deepEqual(await waitForDialog(stack), { type: "alert", message: stack });
    assert.equal(resumed, false);
    await trace("Isolated alert received; checking host");
    assert.equal(await win.webContents.executeJavaScript("1 + 1"), 2);
    assert.equal(nativeDialogs, 0);
    assert.equal((await command({ method: "handleDialog", accept: true })).ok, true);
    assert.equal(await alertResult, "resumed");

    await trace("Alert resumed");
    for (const accept of [true, false]) {
      const result = guest.executeJavaScript(`confirm('confirm-${accept}')`);
      await waitForDialog(`confirm-${accept}`);
      assert.equal((await command({ method: "handleDialog", accept })).ok, true);
      assert.equal(await result, accept);
    }
    await trace("Confirm cases passed");
    // 未经过包装的隔离世界也不能回退成原生系统框。
    await guest.executeJavaScriptInIsolatedWorld(999, [
      { code: "alert('unwrapped-native-fallback'); true" },
    ]);
    assert.equal(nativeDialogs, 0);
    await guest.executeJavaScript("document.body.appendChild(document.createElement('iframe'))");
    const frameResult = guest.executeJavaScript("frames[0].confirm('iframe-confirm')");
    await waitForDialog("iframe-confirm");
    await command({ method: "handleDialog", accept: true });
    assert.equal(await frameResult, true);
    assert.equal(nativeDialogs, 0);

    await trace("Iframe passed");
    // 重绑会通过 manager 的恢复 flight 重载首屏脚本，回复不能反过来等待该导航。
    if (guest.debugger.isAttached()) guest.debugger.detach();
    const destroyed = new Promise((resolve) => guest.once("destroyed", resolve));
    const replacementAttached = new Promise((resolve) => {
      win.webContents.once("did-attach-webview", (_event, replacement) => resolve(replacement));
    });
    await win.webContents.executeJavaScript(`
      document.querySelector('webview').remove();
      const replacement = document.createElement('webview');
      replacement.src = 'data:text/html,<h1>recovery fixture</h1>';
      document.body.appendChild(replacement);
      true;
    `);
    await destroyed;
    guest = await replacementAttached;
    if (guest.isLoading()) await new Promise((resolve) => guest.once("did-stop-loading", resolve));
    assert.equal(manager.attachGuest(tabId, guest.id, context).ok, true);
    manual.bindGuest(tabId, guest.id, win.id);
    let recoveryCompleted = false;
    const recovery = manager.ensureResidentFromRenderer({ tabId, ...context }).then(
      () => {
        recoveryCompleted = true;
      },
      (error) => error,
    );
    await waitForDialog("first-screen");
    assert.equal(recoveryCompleted, false);
    assert.equal(nativeDialogs, 0);
    const recoveryReply = await manager.execute(
      { ...context, requestId: "handle-recovery-dialog" },
      { method: "handleDialog", tabId, accept: true },
      AbortSignal.timeout(2_000),
    );
    assert.equal(recoveryReply.ok, true, JSON.stringify(recoveryReply));
    assert.equal(await recovery, undefined);
    assert.equal(await guest.executeJavaScript("window.firstScreenReady"), true);
    assert.equal(nativeDialogs, 0);
    await trace("Rebound guest first-screen dialog passed");

    const cancelled = guest.executeJavaScript("confirm('session-close')");
    await waitForDialog("session-close");
    manager.closeSession(context);
    assert.equal(await cancelled, false);
    // 释放给用户后恢复原有带来源对话框；再次认领后重新隔离。
    await trace("Session cleanup passed");
    await guest.executeJavaScript("alert('manual browsing')");
    assert.equal(nativeDialogs, 1);
    assert.equal((await command({ method: "claimTab" })).ok, true);
    const reclaimed = guest.executeJavaScript("alert('reclaimed')");
    await waitForDialog("reclaimed");
    await command({ method: "handleDialog", accept: true });
    await reclaimed;
    assert.equal(nativeDialogs, 1);
    assert.equal((await command({ method: "getDialog" })).dialog, null);
    await trace("Manual/reclaimed passed");
    manager.closeWindow(win.id);
    manual.dispose();
    console.log(
      "PASS: real Electron first-screen script, recovery navigation, alert/confirm, iframe, detached CDP, responsive host, session cleanup and manual/reclaimed ownership; no automation native dialogs",
    );
    clearTimeout(deadline);
    app.exit(0);
  } catch (error) {
    await trace(error.stack ?? String(error));
    console.error(error);
    clearTimeout(deadline);
    app.exit(1);
  }
}
