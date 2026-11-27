import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { build } from "esbuild";

const require = createRequire(import.meta.url);
const scripts = dirname(fileURLToPath(import.meta.url));
const ui = resolve(scripts, "../../ui/src");
const base = process.platform === "win32" ? "D:/tmp" : tmpdir();
await mkdir(base, { recursive: true });
const output = await mkdtemp(join(base, "picode-pi-oauth-e2e-"));
try {
  await build({
    entryPoints: [join(scripts, "pi-provider-auth-fixture/renderer.tsx")],
    outfile: join(output, "renderer.js"),
    bundle: true,
    jsx: "automatic",
    alias: { "@": ui },
    define: { "process.env.NODE_ENV": '"production"', "import.meta.env": '{"DEV":false}' },
    loader: { ".svg": "dataurl", ".png": "dataurl" },
    plugins: [
      {
        name: "raw-assets",
        setup(builder) {
          builder.onResolve({ filter: /\?raw$/ }, (args) => ({
            path: resolve(args.resolveDir, args.path.slice(0, -4)),
            namespace: "fixture-raw",
          }));
          builder.onLoad({ filter: /.*/, namespace: "fixture-raw" }, async (args) => ({
            contents: await readFile(args.path, "utf8"),
            loader: "text",
          }));
        },
      },
    ],
  });
  await writeFile(
    join(output, "index.html"),
    '<!doctype html><meta charset="utf-8"><div id="root"></div><script src="renderer.js"></script>',
  );
  await writeFile(
    join(output, "main.cjs"),
    `
    const { app, BrowserWindow } = require('electron');
    const assert = require('node:assert/strict');
    app.setPath('userData', __dirname);
    app.whenReady().then(async () => {
      const win = new BrowserWindow({show:false});
      await win.loadFile(require('node:path').join(__dirname, 'index.html'));
      const wait = async (fn) => {
        const end = Date.now() + 5000;
        while (Date.now() < end) {
          let value;
          try {
            value = await win.webContents.executeJavaScript(fn);
          } catch (error) {
            throw new Error('evaluate failed: ' + fn + ' :: ' + error.message);
          }
          if (value) return value;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        throw new Error('Timed out: ' + fn);
      };
      const direct = async (fn) => { try { return await win.webContents.executeJavaScript(fn); } catch (error) { throw new Error('direct failed: ' + fn + ' :: ' + error.message); } };
      const fs = require('node:fs');
      const shot = async (name) => {
        if (!process.env.PICODE_E2E_SHOT_DIR) return;
        const image = await win.webContents.capturePage();
        fs.writeFileSync(require('node:path').join(process.env.PICODE_E2E_SHOT_DIR, name + '.png'), image.toPNG());
      };
      const press = "for (const type of ['pointerdown','mousedown','pointerup','mouseup','click']) el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0 }));";
      const click = (name) => wait('(() => { const el = [...document.querySelectorAll("button")].find(b => b.textContent.trim() === ' + JSON.stringify(name) + ' && !b.disabled); if (!el) return false; ' + press + ' return true; })()');
      const clickTestId = (id) => wait('(() => { const el = [...document.querySelectorAll("[data-testid]")].find(n => n.dataset.testid === "' + id + '"); if (!el || el.disabled) return false; ' + press + ' return true; })()');
      const fillTestId = (id, value) => wait('(() => { const el = [...document.querySelectorAll("[data-testid]")].find(n => n.dataset.testid === "' + id + '"); if (!el) return false; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, ' + JSON.stringify(value) + '); el.dispatchEvent(new Event("input", { bubbles: true })); return true; })()');
      const gone = (id) => wait('(() => ![...document.querySelectorAll("[data-testid]")].some(n => n.dataset.testid === "' + id + '"))()');
      const text = (value) => wait('document.body.innerText.includes(' + JSON.stringify(value) + ')');
      const focusAfterExternalCredentialChange = async (isConnected) => {
        await direct('document.dispatchEvent(new CustomEvent("fixture-external-credential-change", { detail: ' + isConnected + ' })); window.dispatchEvent(new Event("focus"))');
      };
      const pushRuntimeCatalogChange = async (isConnected) => {
        await direct('document.dispatchEvent(new CustomEvent("fixture-runtime-catalog-push", { detail: ' + isConnected + ' }))');
      };
      await text('Available models');
      await text('fixture-model');
      await clickTestId('pi-thought-high');
      await wait('document.querySelector("#root").dataset.thought === "high"');
      await clickTestId('pi-default-model-change');
      await text('Choose the default model');
      await clickTestId('pi-model-option-fixture/fixture-reasoning');
      await wait('document.querySelector("#root").dataset.model === "fixture-reasoning"');
      await text('fixture-reasoning');
      await shot('model-settings-default');
      await click('Providers');
      await text('fixture-model');
      await clickTestId('pi-provider-more-fixture');
      await text('Test connection');
      await direct('document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))');
      await fillTestId('pi-provider-search', 'zzz');
      await text('No provider matches this search.');
      await shot('model-settings-providers');
      await clickTestId('pi-provider-auth-open');
      await text('Choose an OAuth provider');
      await shot('model-settings-oauth-dialog');
      await text('Fixture OAuth');
      assert.equal(await direct('document.body.innerText.includes("API-only Provider")'), false);
      await clickTestId('pi-provider-auth-login-fixture-oauth');
      await text('Fixture authorization code');
      await shot('model-settings-oauth-flow');
      await click('Close');
      await gone('pi-provider-auth-dialog');
      await clickTestId('pi-provider-auth-open');
      await text('Sign-in cancelled.');
      await clickTestId('pi-provider-auth-login-fixture-oauth');
      await text('Fixture authorization code');
      await clickTestId('pi-provider-auth-cancel');
      await text('Sign-in cancelled.');
      await text('Choose an OAuth provider');
      await gone('pi-provider-auth-answer');
      await clickTestId('pi-provider-auth-login-fixture-oauth');
      await text('Fixture authorization code');
      await fillTestId('pi-provider-auth-answer', 'fixture-code');
      await click('Submit');
      await text('OAuth credential saved');
      await click('Close');
      await gone('pi-provider-auth-dialog');
      await fillTestId('pi-provider-search', 'fixture-oauth-model');
      await text('fixture-oauth-model');
      await gone('pi-provider-more-fixture-oauth');
      await click('Default Model');
      await clickTestId('pi-default-model-change');
      await wait('!![...document.querySelectorAll("[data-testid]")].find(n => n.dataset.testid === "pi-model-option-fixture-oauth/fixture-oauth-model")');
      await text('fixture-oauth-model');
      await clickTestId('pi-model-option-fixture-oauth/fixture-oauth-model');
      await wait('document.querySelector("#root").dataset.model === "fixture-oauth-model"');
      await click('Providers');
      await clickTestId('pi-provider-auth-open');
      await clickTestId('pi-provider-auth-logout-fixture-oauth');
      await text('Authentication not configured');
      await click('Close');
      await gone('pi-provider-auth-dialog');
      await text('No provider matches this search.');
      await fillTestId('pi-provider-search', '');
      await text('fixture-model');
      assert.equal(await direct('document.querySelector("#root").dataset.refreshes'), '3');
      const readRefreshCount = () => direct('Number(document.querySelector("#root").dataset.refreshes)');
      const beforeExternalLogin = await readRefreshCount();
      await focusAfterExternalCredentialChange(true);
      await wait('Number(document.querySelector("#root").dataset.refreshes) > ' + beforeExternalLogin);
      await text('fixture-oauth-model');
      await text('fixture-model');
      await wait('[...document.querySelectorAll("[data-testid]")].some(n => n.dataset.testid === "pi-provider-more-fixture")');
      await click('Default Model');
      await clickTestId('pi-default-model-change');
      await wait('[...document.querySelectorAll("[data-testid]")].some(n => n.dataset.testid === "pi-model-option-fixture-oauth/fixture-oauth-model")');
      await click('Close');
      await click('Providers');
      const beforeExternalLogout = await readRefreshCount();
      await focusAfterExternalCredentialChange(false);
      await wait('Number(document.querySelector("#root").dataset.refreshes) > ' + beforeExternalLogout);
      await wait('!document.body.innerText.includes("fixture-oauth-model")');
      await wait('[...document.querySelectorAll("[data-testid]")].some(n => n.dataset.testid === "pi-provider-more-fixture")');
      await text('fixture-model');
      const beforePushLogin = await readRefreshCount();
      await pushRuntimeCatalogChange(true);
      await wait('Number(document.querySelector("#root").dataset.refreshes) > ' + beforePushLogin);
      await text('fixture-oauth-model');
      const beforePushLogout = await readRefreshCount();
      await pushRuntimeCatalogChange(false);
      await wait('Number(document.querySelector("#root").dataset.refreshes) > ' + beforePushLogout);
      await wait('!document.body.innerText.includes("fixture-oauth-model")');
      process.stdout.write('Electron model settings passed: summary, model picker, provider list, OAuth dialog, cancel, login, OAuth model visibility, logout removal, external credential focus refresh, runtime catalog push refresh.\\n');
      app.exit(0);
    }).catch((error) => { process.stderr.write(String(error) + '\\n'); app.exit(1); });
  `,
  );
  const { ELECTRON_RUN_AS_NODE: _runAsNode, ...electronEnv } = process.env;
  const result = await promisify(execFile)(require("electron"), [join(output, "main.cjs")], {
    env: { ...electronEnv, PICODE_E2E_SHOT_DIR: process.env.PICODE_E2E_SHOT_DIR ?? "" },
    timeout: 25_000,
  });
  process.stdout.write(result.stdout);
} finally {
  await rm(output, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
}
