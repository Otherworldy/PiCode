import assert from "node:assert/strict";
import { _electron as electron } from "playwright-core";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";

let phase = "bundle";
let app;
const watchdog = setTimeout(() => {
  console.error(`Compaction browser regression timed out (${phase})`);
  app?.process().kill();
  process.exit(1);
}, 180_000);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const tempRoot = process.platform === "win32" ? "D:/tmp" : tmpdir();
await mkdir(tempRoot, { recursive: true });
const output = await mkdtemp(join(tempRoot, "picode-compaction-browser-"));
try {
  const require = createRequire(join(root, "packages/desktop/package.json"));
  const { build } = require("esbuild");
  const shared = JSON.parse(await readFile(join(root, "packages/shared/package.json"), "utf8"));
  const fixture = join(root, "packages/ui/test/compaction-model-browser/fixture.tsx");
  const stubs = new Set([
    "@/hooks/usePiCodeSessionService.js",
    "@/settings/ProviderSetupDialog.js",
    "@/components/ai-elements/code-block.js",
    "@/hooks/usePiCodeConfig.js",
    "@/hooks/useProviderSettingsView.js",
    "@/hooks/useSettingService.js",
    "@/hooks/useUsageEntitlement.js",
    "@/settings/model-provider-section/useCodingPlanEntitlements.js",
    "@/settings/model-provider-section/useEnterpriseCodingPlanProducts.js",
    "@/settings/CodingPlanUpgradeDialogProvider.js",
    "@/v4/composer/toolbarShortcuts.js",
    "@/shortcuts/useShortcutBindings.js",
  ]);
  await build({
    entryPoints: [fixture],
    outfile: join(output, "fixture.js"),
    bundle: true,
    platform: "browser",
    format: "iife",
    jsx: "automatic",
    alias: {
      "@": join(root, "packages/ui/src"),
      ...Object.fromEntries(
        Object.entries(shared.exports).map(([key, path]) => [
          `@picode/shared${key === "." ? "" : key.slice(1)}`,
          resolve(root, "packages/shared", path),
        ]),
      ),
    },
    plugins: [
      {
        name: "fixture-ports",
        setup(builder) {
          builder.onResolve({ filter: /^@\// }, (args) =>
            stubs.has(args.path) ? { path: args.path, namespace: "fixture-ports" } : undefined,
          );
          builder.onLoad({ filter: /.*/, namespace: "fixture-ports" }, () => ({
            contents: `export * from ${JSON.stringify(fixture)};`,
            loader: "js",
            resolveDir: root,
          }));
        },
      },
    ],
    loader: { ".svg": "dataurl", ".png": "dataurl", ".woff2": "file", ".ttf": "file" },
    define: {
      "process.env.NODE_ENV": '"production"',
      "import.meta.env": '{"PROD":true,"DEV":false}',
    },
    logLevel: "warning",
  });
  // Compile the application's actual Tailwind utilities for narrow-screen layout checks.
  const { build: buildStyles } = await import(pathToFileURL(require.resolve("vite")).href);
  const { default: tailwindcss } = await import(
    pathToFileURL(require.resolve("@tailwindcss/vite")).href
  );
  await buildStyles({
    configFile: false,
    root,
    plugins: [tailwindcss()],
    logLevel: "warn",
    build: {
      outDir: output,
      emptyOutDir: false,
      rollupOptions: {
        input: join(root, "packages/ui/src/styles.css"),
        output: {
          assetFileNames: (asset) =>
            asset.names.some((name) => name.endsWith(".css"))
              ? "app.css"
              : "assets/[name]-[hash][extname]",
        },
      },
    },
  });
  await writeFile(
    join(output, "index.html"),
    '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="app.css"><div id="root"></div><script src="fixture.js"></script>',
  );
  await writeFile(
    join(output, "main.cjs"),
    `const {app,BrowserWindow}=require('electron');app.whenReady().then(()=>{const win=new BrowserWindow({show:false,webPreferences:{contextIsolation:true}});win.loadFile(${JSON.stringify(join(output, "index.html"))});});`,
  );
  phase = "electron launch";
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({ args: [join(output, "main.cjs")], timeout: 20_000, env });
  const page = await app.firstWindow({ timeout: 20_000 });
  page.setDefaultTimeout(10_000);
  page.setDefaultNavigationTimeout(15_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  for (const locale of ["en-US", "zh-CN"]) {
    for (const width of [1100, 390]) {
      phase = `${locale} ${width}`;
      await page.setViewportSize({ width, height: 844 });
      await page.goto(
        `file:///${join(output, "index.html").replaceAll("\\", "/")}?locale=${locale}`,
      );
      const label =
        locale === "zh-CN" ? "上下文总结模型（Compact）" : "Context compaction model (Compact)";
      const follow = locale === "zh-CN" ? "跟随会话模型" : "Follow session model";
      const source = locale === "zh-CN" ? "独立配置" : "Configured separately";
      const selector = page.getByRole("combobox", { name: label, exact: true });
      await selector.getByText(follow, { exact: true }).waitFor();
      const model = await page.evaluate(() => window.compactionScenario.configuredId);
      await selector.click();
      await page.getByRole("option", { name: `Test/${model}`, exact: true }).click();
      await selector.getByText(`Test/${model}`, { exact: true }).waitFor();
      assert.deepEqual(await page.evaluate(() => window.compactionScenario.requests.at(-1)), {
        workspacePath: "/workspace",
        workspaceIdentity: "remote:fixture",
        action: "setDefault",
        compactionProvider: "test",
        compactionModel: model,
      });
      const trigger = page.getByTestId("chat-context-usage-trigger");
      await trigger.hover();
      const row = page.getByTestId("context-compaction-model");
      await row.getByText(source, { exact: true }).waitFor();
      assert.ok((await row.textContent()).includes(`test/${model}`));
      await page.evaluate(() => window.compactionScenario.changeDraft());
      await page.waitForFunction(
        () =>
          document.querySelector('[data-testid="v4-model-config"]')?.getAttribute("data-model") ===
          "another-draft",
      );
      assert.ok((await row.textContent()).includes(`test/${model}`));
      assert.equal((await row.textContent()).includes("draft/"), false);
      assert.equal(await row.evaluate((el) => el.scrollWidth <= el.clientWidth), true);
      assert.equal(
        await selector.evaluate((el) => el.getBoundingClientRect().right <= innerWidth),
        true,
      );
      await page.mouse.move(width - 1, 0);
      await page.evaluate(() => {
        window.compactionScenario.failNext = true;
      });
      await selector.click();
      await page.getByRole("option", { name: follow, exact: true }).click();
      await page.waitForFunction(() => !window.compactionScenario.failNext);
      await selector.getByText(`Test/${model}`, { exact: true }).waitFor();
      await selector.click();
      await page.getByRole("option", { name: follow, exact: true }).click();
      await selector.getByText(follow, { exact: true }).waitFor();
      assert.deepEqual(await page.evaluate(() => window.compactionScenario.requests.at(-1)), {
        workspacePath: "/workspace",
        workspaceIdentity: "remote:fixture",
        action: "setDefault",
        compactionProvider: "",
        compactionModel: "",
      });
      await trigger.hover();
      await row.getByText(follow, { exact: true }).waitFor();
      assert.ok((await row.textContent()).includes("session/committed"));
      await page.evaluate(() => window.compactionScenario.project(undefined));
      await row.waitFor({ state: "hidden" });
      await trigger.waitFor({ state: "hidden" });
      await page.evaluate(() => window.compactionScenario.stale(false));
      await selector.getByText(/removed\/stored\/model/).waitFor();
      assert.equal((await selector.textContent()).includes(follow), false);
      await selector.click();
      assert.equal(
        await page
          .getByRole("option", { name: /removed\/stored\/model/ })
          .getAttribute("aria-disabled"),
        "true",
      );
      await page.keyboard.press("Escape");
      await page.evaluate(() => window.compactionScenario.stale(true));
      await selector.getByText(/removed\/stored\/model/).waitFor();
      await selector.click();
      await page.getByRole("option", { name: follow, exact: true }).click();
      await selector.getByText(follow, { exact: true }).waitFor();
    }
  }
  assert.deepEqual(errors, []);
  console.log(
    "Compaction browser regression passed (en-US/zh-CN, desktop/mobile, clear/stale/old Host)",
  );
} finally {
  phase = "cleanup";
  if (app)
    await Promise.race([
      app.close(),
      new Promise((resolve) =>
        setTimeout(() => {
          app.process().kill();
          resolve();
        }, 5_000).unref(),
      ),
    ]);
  await rm(output, { recursive: true, force: true });
  clearTimeout(watchdog);
}
