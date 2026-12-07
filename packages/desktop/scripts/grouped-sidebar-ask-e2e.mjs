import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import { build } from "esbuild";
import { _electron as electron } from "playwright-core";
import { build as buildStyles } from "vite";

const scripts = dirname(fileURLToPath(import.meta.url));
const ui = resolve(scripts, "../../ui/src");
const temp = process.platform === "win32" ? "D:/tmp" : tmpdir();
await mkdir(temp, { recursive: true });
const output = await mkdtemp(join(temp, "picode-grouped-sidebar-ask-"));
let app;
try {
  await build({
    entryPoints: [join(scripts, "grouped-sidebar-ask-fixture/renderer.tsx")],
    outfile: join(output, "renderer.js"),
    bundle: true,
    jsx: "automatic",
    alias: { "@": ui },
    define: {
      "process.env.NODE_ENV": '"production"',
      "import.meta.env": '{"PROD":true,"DEV":false}',
    },
  });
  await buildStyles({
    configFile: false,
    cacheDir: join(output, "vite-cache"),
    plugins: [tailwindcss()],
    logLevel: "warn",
    build: {
      outDir: output,
      emptyOutDir: false,
      rollupOptions: {
        input: join(ui, "styles.css"),
        output: {
          assetFileNames: (asset) =>
            asset.names.includes("styles.css") ? "app.css" : "assets/[name]-[hash][extname]",
        },
      },
    },
  });
  await writeFile(
    join(output, "index.html"),
    '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="app.css"><div id="root"></div><script src="renderer.js"></script>',
  );
  await writeFile(
    join(output, "main.cjs"),
    `const { app, BrowserWindow } = require('electron');
    const { join } = require('node:path');
    app.setPath('appData', __dirname);
    app.setPath('userData', join(__dirname, 'profile'));
    app.whenReady().then(async () => {
      const win = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } });
      await win.loadFile(join(__dirname, 'index.html'));
    }).catch((error) => { console.error(error); app.exit(1); });`,
  );

  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({ args: [join(output, "main.cjs")], env, timeout: 20_000 });
  const page = await app.firstWindow({ timeout: 10_000 });
  page.setDefaultTimeout(5_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const question = page.locator('[data-grouped-task-key="question"]');
  const other = page.locator('[data-grouped-task-key="other"]');
  const badges = page.locator('aside [data-slot="badge"]');
  const ask = question.locator('[data-task-interaction-badge="userInput"]');
  const select = async (row, title) => {
    await row.getByText(title, { exact: true }).click();
    await page.mouse.move(600, 300);
    assert.match(await row.getAttribute("class"), /\bbg-selected\b/);
  };
  const publish = (event) =>
    page.evaluate((name) => document.dispatchEvent(new Event(name)), event);
  const assertWaiting = async () => {
    await ask.getByText("Awaiting approval", { exact: true }).waitFor({ state: "visible" });
    assert.equal(await badges.count(), 1);
  };

  await question.getByText("Plugin question", { exact: true }).waitFor({ state: "visible" });
  assert.match(await question.getAttribute("class"), /\bbg-selected\b/);
  assert.equal(await badges.count(), 0);
  await publish("fixture-ask-waiting");
  await assertWaiting();
  await select(other, "Other session");
  assert.doesNotMatch(await question.getAttribute("class"), /\bbg-selected\b/);
  await assertWaiting();
  await publish("fixture-ask-answered");
  assert.equal(
    await badges.count(),
    0,
    "answer must clear the badge while another row is selected",
  );
  await select(question, "Plugin question");
  assert.doesNotMatch(await other.getAttribute("class"), /\bbg-selected\b/);
  assert.equal(await badges.count(), 0, "reselecting the answered row must not restore the badge");
  assert.deepEqual(errors, []);
  process.stdout.write(
    "Electron grouped sidebar ask passed: waiting badge appeared, stayed on its row across selection, and cleared after answer.\n",
  );
} finally {
  try {
    if (app) {
      const kill = setTimeout(() => app.process().kill(), 5_000);
      try {
        await app.close();
      } finally {
        clearTimeout(kill);
      }
    }
  } finally {
    await rm(output, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
}
