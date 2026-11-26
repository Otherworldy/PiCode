import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const require = createRequire(join(root, "packages/desktop/package.json"));
const { build } = require("esbuild");
const tempRoot = process.platform === "win32" ? "D:/tmp" : "/tmp";
await mkdir(tempRoot, { recursive: true });
const output = await mkdtemp(join(tempRoot, "picode-session-pane-subagent-panel-"));
const fixture = join(root, "packages/ui/test/session-pane-subagent-panel-browser/fixture.tsx");
const paneSource = await readFile(join(root, "packages/ui/src/v4/SessionPane.tsx"), "utf8");
const hooks = new Set([
  "useServices",
  "useWorkspaceServices",
  "useWorkspaceHomePath",
  "useSettingService",
  "StoreProvider",
  "IntlProvider",
  "useSlashCommands",
  "useStartPlanRecommendation",
  "CodingPlanUpgradeDialogProvider",
  "TabStoreProvider",
  "usePendingCommandRecovery",
  "useV4SessionQuotaBanner",
  "useDraftSessionPrewarm",
  "useDraftRuntimeRebuildGate",
  "useDraftModelReadinessGate",
  "useDraftConfigControl",
  "V4ConversationContext",
  "useConversationProjection",
  "toast",
  "logger",
]);
// Stub only infrastructure and visual leaves; SessionPane and its panel orchestration are bundled unchanged.
const replacements = new Map();
for (const match of paneSource.matchAll(/import\s*\{([^}]+)\}\s*from\s*["'](@\/[^"']+)["']/g)) {
  const [, names, path] = match;
  const name = path.split("/").at(-1).replace(/\.js$/, "");
  const exports = names
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s && !s.startsWith("type "));
  if (hooks.has(name)) replacements.set(path, `export * from ${JSON.stringify(fixture)};`);
  else if (/^[A-Z]/.test(name) && name !== "SessionPane") {
    replacements.set(
      path,
      exports
        .map(
          (n) =>
            `export { ${/Provider|Boundary|Transition/.test(n) ? "Wrapper" : "Empty"} as ${n} } from ${JSON.stringify(fixture)};`,
        )
        .join("\n"),
    );
  }
}
replacements.set(
  "@/plugin-ui/index.js",
  `export { Wrapper as PluginUiSessionProvider, isPluginUiPinnedToolRow } from ${JSON.stringify(fixture)};`,
);
replacements.set(
  "@/v4/ConversationStatusPanel.js",
  `export { ConversationStatusPanel } from ${JSON.stringify(fixture)};`,
);
replacements.set(
  "@/v4/ConversationTimeline.js",
  `export { Timeline as ConversationTimeline } from ${JSON.stringify(fixture)};`,
);
replacements.set(
  "@/v4/ConversationComposer.js",
  `export { ConversationComposer } from ${JSON.stringify(fixture)};`,
);
await build({
  stdin: {
    contents: `import { mount } from ${JSON.stringify(fixture)}; mount();`,
    resolveDir: root,
    loader: "tsx",
  },
  outfile: join(output, "fixture.js"),
  bundle: true,
  platform: "browser",
  format: "iife",
  jsx: "automatic",
  alias: { "@": join(root, "packages/ui/src") },
  plugins: [
    {
      name: "pane-fixture-ports",
      setup(builder) {
        builder.onResolve({ filter: /^@\// }, (args) =>
          replacements.has(args.path) ? { path: args.path, namespace: "pane-fixture" } : undefined,
        );
        builder.onLoad({ filter: /.*/, namespace: "pane-fixture" }, (args) => ({
          contents: replacements.get(args.path),
          loader: "js",
          resolveDir: root,
        }));
      },
    },
  ],
  loader: { ".png": "dataurl", ".svg": "dataurl" },
  define: {
    "process.env.NODE_ENV": '"production"',
    "import.meta.env": '{"PROD":true,"DEV":false}',
  },
  logLevel: "warning",
});
await writeFile(
  join(output, "index.html"),
  '<!doctype html><meta charset="utf-8"><div id="root"></div><script src="fixture.js"></script>',
);
await writeFile(
  join(output, "main.cjs"),
  `const {app,BrowserWindow}=require('electron');app.whenReady().then(()=>{const win=new BrowserWindow({show:false,webPreferences:{backgroundThrottling:false}});win.loadFile(${JSON.stringify(join(output, "index.html"))});});`,
);
console.log(`SessionPane subagent panel fixture built: ${output}`);
if (!process.argv.includes("--build-only")) {
  const { _electron: electron } = await import("playwright-core");
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({ args: [join(output, "main.cjs")], env, timeout: 10_000 });
  const watchdog = setTimeout(() => {
    app.process().kill();
    process.exit(1);
  }, 240_000);
  try {
    const page = await app.firstWindow({ timeout: 10_000 });
    page.setDefaultTimeout(10_000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    for (const [running, ended, expected] of [
      [1, 0, "child-A"],
      [0, 1, "ended:1"],
    ]) {
      await page.goto(pathToFileURL(join(output, "index.html")).href);
      await page.getByTestId("scope").waitFor();
      await page.evaluate(
        ([running, ended]) => {
          window.paneSubagentScenario.projectAgents("B", running, ended);
          window.paneSubagentScenario.switchSession("B");
        },
        [running, ended],
      );
      await page.waitForFunction(
        () => document.querySelector('[data-testid="agent-section-open"]').textContent === "true",
      );
      // A receives its activity while B is displayed; both counts stay the same when switching back.
      await page.evaluate(
        ([running, ended]) => window.paneSubagentScenario.projectAgents("A", running, ended),
        [running, ended],
      );
      await page.evaluate(() => window.paneSubagentScenario.switchSession("A"));
      await page.waitForFunction(
        () => document.querySelector('[data-testid="scope"]').textContent === "A",
      );
      assert.equal(
        await page.getByTestId("visible-agents").textContent({ timeout: 1500 }),
        expected,
      );
      await page.getByTestId("toggle-agents").click();
      assert.equal(await page.getByTestId("agent-section-open").textContent(), "false");
      await page.evaluate(() => window.paneSubagentScenario.projectOrdinaryUpdate());
      assert.equal(
        await page.getByTestId("agent-section-open").textContent(),
        "false",
        "ordinary updates preserve manual collapse",
      );
      console.log(
        `PASS actual SessionPane: background activity, running=${running}, ended=${ended}`,
      );
    }
    assert.deepEqual(errors, []);
  } finally {
    clearTimeout(watchdog);
    await app.close();
  }
}
