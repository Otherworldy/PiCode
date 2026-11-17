import assert from "node:assert/strict";
import { runOwnershipScenarios } from "./background-browser-session/ownership-scenarios.mjs";
import { build } from "esbuild";
import { _electron as electron } from "playwright-core";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// 与 session-reload-browser.mjs 一样使用仓库已安装的 esbuild + Electron。
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const tempRoot = process.platform === "win32" ? "D:/tmp" : "/tmp";
await mkdir(tempRoot, { recursive: true });
const output = await mkdtemp(join(tempRoot, "picode-background-browser-session-"));
console.log(`Artifacts: ${output}`);
let app;
const watchdog = setTimeout(() => {
  console.error("FAIL background browser session: exceeded 180s deadline");
  app?.process().kill();
  process.exit(1);
}, 180_000);

try {
  const shared = JSON.parse(await readFile(join(root, "packages/shared/package.json"), "utf8"));
  const stubs = new Map([
    [
      join(root, "packages/ui/src/hooks/useServices.tsx"),
      `const services = {zcodeSessionService: {closeSession: async () => {
        throw new Error('Unexpected session close in browser-only fixture');
      }}}; export const useServices = () => services;`,
    ],
    [
      join(root, "packages/ui/src/plugin-ui/index.ts"),
      `export function openPluginUiSidePane() { throw new Error('Unexpected plugin UI'); }`,
    ],
    [
      join(root, "packages/ui/src/logger.ts"),
      "const noop = () => {}; export const logger = {debug:noop,info:noop,warn:noop,error:noop}; export const logMemoryDiagnostics = noop;",
    ],
  ]);
  const result = await build({
    absWorkingDir: root,
    entryPoints: [join(root, "packages/ui/test/background-browser-session/fixture.tsx")],
    outfile: join(output, "fixture.js"),
    bundle: true,
    platform: "browser",
    format: "iife",
    jsx: "automatic",
    metafile: true,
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
        name: "browser-fixture-dependencies-only",
        setup(builder) {
          builder.onLoad(
            { filter: /[\\/](?:hooks[\\/]useServices|plugin-ui[\\/]index|logger)\.tsx?$/ },
            ({ path }) => {
              const contents = stubs.get(path);
              if (contents !== undefined) return { contents, loader: "ts" };
            },
          );
        },
      },
    ],
    define: {
      "process.env.NODE_ENV": '"production"',
      "import.meta.env": '{"PROD":true,"DEV":false}',
    },
    logLevel: "warning",
  });
  // 防止测试误把被测 hook 或其状态 helper 换成 fixture 实现。
  for (const file of [
    "packages/ui/src/hooks/useAppPanels.ts",
    "packages/ui/src/lib/workspaceSidePane.ts",
    "packages/ui/src/app-shell/useTaskSidePaneMemoryBridge.ts",
    "packages/ui/src/lib/taskSidePaneMemory.ts",
  ]) {
    assert.ok(result.metafile.inputs[file], `Bundle must contain actual ${file}`);
    assert.equal(stubs.has(join(root, file)), false);
  }
  await writeFile(join(output, "metafile.json"), JSON.stringify(result.metafile, null, 2));
  await writeFile(
    join(output, "index.html"),
    '<!doctype html><meta charset="utf-8"><div id="root"></div><script src="fixture.js"></script>',
  );
  await writeFile(
    join(output, "main.cjs"),
    `const {app,BrowserWindow}=require('electron');app.whenReady().then(()=>{const win=new BrowserWindow({show:false,webPreferences:{contextIsolation:true,backgroundThrottling:false}});win.loadFile(${JSON.stringify(join(output, "index.html"))});});`,
  );
  console.log("PASS build: actual useAppPanels + workspaceSidePane + taskSidePaneMemory");

  if (!process.argv.includes("--build-only")) {
    const browserEnv = { ...process.env };
    delete browserEnv.ELECTRON_RUN_AS_NODE;
    app = await electron.launch({
      args: [join(output, "main.cjs")],
      timeout: 20_000,
      env: browserEnv,
    });
    const page = await app.firstWindow({ timeout: 20_000 });
    page.setDefaultTimeout(5_000);
    page.setDefaultNavigationTimeout(10_000);
    let errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const failures = [];
    const snapshot = () => page.evaluate(() => window.backgroundBrowserScenario.snapshot());
    const switchTo = (scope) =>
      page.evaluate((name) => window.backgroundBrowserScenario.switchTo(name), scope);
    const emit = (...batch) =>
      page.evaluate((events) => window.backgroundBrowserScenario.emit(events), batch);
    const visible = async (ids, message) =>
      assert.deepEqual(await page.getByRole("tab").allTextContents(), ids, message);
    const mountedOnce = async (id) =>
      assert.deepEqual(
        (await snapshot()).counts[id],
        { mounts: 1, unmounts: 0 },
        `${id}: background shell must stay mounted across workspace/session switches`,
      );
    let scopes;
    const payload = (scopeName, tabId) => {
      const scope = scopes[scopeName];
      return {
        workspaceKey: scope.workspaceIdentity.trim() || scope.workspacePath,
        remoteSessionId: scope.remoteSessionId,
        sessionId: scope.sessionId,
        tabId,
        browserId: `fixture-browser-${scopeName}`,
        browserGeneration: 1,
      };
    };
    const ready = (scope, id) => ({ type: "ready", payload: payload(scope, id) });
    const residency = (type, scope, id, generation, state) => ({
      type,
      payload: { ...payload(scope, id), generation, residency: state },
    });
    async function scenario(name, run) {
      if (process.argv.includes("--ownership-only") && !name.startsWith("ownership:")) return;
      errors = [];
      try {
        // 真正重载文档，隔离生产模块的内存，不直接写入其私有缓存。
        await page.goto(pathToFileURL(join(output, "index.html")).href);
        await page.waitForFunction(() => {
          const state = window.backgroundBrowserScenario?.snapshot();
          return state && Object.values(state.subscriptions).every((size) => size === 1);
        });
        scopes = await page.evaluate(() => window.backgroundBrowserScenario.scopes);
        await run();
        assert.deepEqual(errors, [], "renderer must not throw");
        console.log(`PASS ${name}`);
      } catch (error) {
        const state = await snapshot().catch(() => null);
        failures.push({ name, error: error.stack, state, rendererErrors: errors });
        console.error(`FAIL ${name}\n${error.stack}\nActual state: ${JSON.stringify(state)}`);
      }
    }

    await scenario("background workspace ready survives switching B -> A", async () => {
      await emit(ready("b", "B"));
      await page.getByRole("textbox", { name: "Draft" }).focus();
      const before = await snapshot();
      await emit(ready("a", "A"));
      await visible(["B"], "background A must not replace foreground B");
      assert.equal((await snapshot()).active, before.active);
      assert.equal((await snapshot()).collapsed, before.collapsed);
      assert.equal((await snapshot()).scope, "b");
      assert.equal(
        await page.getByRole("textbox").evaluate((node) => node === document.activeElement),
        true,
      );
      assert.equal(await page.getByTestId("shell-A").count(), 1);
      assert.equal(await page.getByTestId("shell-A").isVisible(), false);
      await switchTo("a");
      await visible(["A"], "switching to A must expose A's background browser tab (not lose it)");
      assert.equal(await page.getByTestId("shell-B").isVisible(), false);
      await mountedOnce("A");
      await mountedOnce("B");
      await switchTo("b");
      await visible(["B"]);
      await mountedOnce("A");
      await mountedOnce("B");
    });

    await scenario("same workspace background session and manual collapse", async () => {
      await switchTo("sibling");
      await emit(ready("sibling", "sibling"));
      await page.getByRole("button", { name: "Toggle panel" }).click();
      assert.equal((await snapshot()).collapsed, true);
      await emit(ready("a", "A"));
      await visible(["sibling"]);
      assert.equal(
        (await snapshot()).collapsed,
        true,
        "background ready must respect manual collapse",
      );
      await switchTo("a");
      await visible(["A"]);
      assert.equal((await snapshot()).collapsed, false);
      assert.equal(await page.getByTestId("shell-sibling").isVisible(), false);
      await switchTo("sibling");
      await visible(["sibling"]);
      assert.equal(
        (await snapshot()).collapsed,
        true,
        "returning owner keeps its manual preference",
      );
      await mountedOnce("A");
      await mountedOnce("sibling");
    });

    await scenario("multiple and replayed ready events are idempotent", async () => {
      await switchTo("sibling");
      await emit(ready("sibling", "sibling"));
      await emit(ready("a", "A-1"), ready("a", "A-2"), ready("a", "A-1"));
      await visible(["sibling"]);
      assert.equal((await snapshot()).active, "browser-use:sibling");
      assert.equal((await snapshot()).tabs.length, 3);
      await switchTo("a");
      await visible(["A-1", "A-2"]);
      await emit(ready("a", "A-1"), ready("a", "A-2"));
      await visible(["A-1", "A-2"]);
      assert.equal((await snapshot()).tabs.length, 3);
      await mountedOnce("A-1");
      await mountedOnce("A-2");
    });

    await scenario("close a newly received background shell before any switch", async () => {
      await emit(ready("b", "B"), ready("a", "closed"));
      assert.equal(await page.getByTestId("shell-closed").count(), 1);
      await emit({ type: "close", payload: payload("a", "closed") });
      assert.equal(
        await page.getByTestId("shell-closed").count(),
        0,
        "background close must remove its shell immediately",
      );
      await switchTo("a");
      await visible([]);
      await switchTo("b");
      await visible(["B"]);
      assert.equal(await page.getByTestId("shell-closed").count(), 0);
    });

    await scenario("cached background close and late events never resurrect a shell", async () => {
      await switchTo("a");
      await emit(ready("a", "closed"), ready("a", "kept"));
      await switchTo("b");
      await emit(ready("b", "B"));
      await emit({ type: "close", payload: payload("a", "closed") });
      await emit(
        { type: "visibility", payload: { ...payload("a", "closed"), visible: true } },
        residency("restore", "a", "closed", 3, "restoring"),
      );
      await switchTo("a");
      await visible(["kept"], "closed shell must not return from workspace memory");
      await emit({ type: "visibility", payload: { ...payload("a", "closed"), visible: true } });
      await switchTo("b");
      await switchTo("a");
      await visible(["kept"]);
      assert.equal(await page.getByTestId("shell-closed").count(), 0);
      assert.equal((await snapshot()).counts.closed.mounts, 1, "closed shell must never remount");
    });

    await scenario("background suspend/restore retains residency and shell", async () => {
      await switchTo("a");
      await emit(ready("a", "A"));
      await emit(residency("suspend", "a", "A", 2, "suspended"));
      assert.equal(await page.getByTestId("shell-A").getAttribute("data-residency"), "suspended");
      await switchTo("b");
      await emit(residency("restore", "a", "A", 3, "restoring"));
      await switchTo("a");
      assert.equal(
        await page.getByTestId("shell-A").getAttribute("data-residency"),
        "restoring",
        "background restore must update the retained A shell",
      );
      await emit(residency("suspend", "a", "A", 2, "suspended"));
      assert.equal(
        await page.getByTestId("shell-A").getAttribute("data-residency"),
        "restoring",
        "stale generation must not overwrite restored residency",
      );
      await mountedOnce("A");
      await switchTo("b");
      await emit(residency("suspend", "a", "A", 4, "suspended"));
      await switchTo("a");
      assert.equal(await page.getByTestId("shell-A").getAttribute("data-residency"), "suspended");
      await mountedOnce("A");
    });

    await scenario(
      "same path/session remote identities and attachments stay isolated",
      async () => {
        assert.equal(scopes.remoteA.workspacePath, scopes.remoteB.workspacePath);
        assert.equal(scopes.remoteA.sessionId, scopes.remoteB.sessionId);
        await switchTo("remoteB");
        await emit(ready("remoteB", "remote-B"));
        await page.getByRole("button", { name: "Toggle panel" }).click();
        const wrongAttachment = {
          ...payload("remoteB", "remote-B"),
          remoteSessionId: "attachment-A",
        };
        await emit(
          { type: "visibility", payload: { ...wrongAttachment, visible: true } },
          {
            type: "suspend",
            payload: { ...wrongAttachment, generation: 9, residency: "suspended" },
          },
          {
            type: "restore",
            payload: { ...wrongAttachment, generation: 10, residency: "restoring" },
          },
        );
        assert.equal((await snapshot()).collapsed, true, "foreign attachment must not reveal B");
        assert.equal(
          (await snapshot()).tabs[0].residency,
          undefined,
          "foreign attachment must not mutate residency",
        );
        await emit(ready("remoteA", "remote-A"));
        await visible(["remote-B"], "same path/session must not leak remote A into remote B");
        assert.equal((await snapshot()).collapsed, true);
        await switchTo("remoteA");
        await visible(["remote-A"], "remote A must retain its own background shell");
        assert.equal(await page.getByTestId("shell-remote-B").isVisible(), false);
        await mountedOnce("remote-A");
        await mountedOnce("remote-B");
      },
    );

    await runOwnershipScenarios({
      scenario,
      switchTo,
      emit,
      ready,
      page,
      snapshot,
      visible,
      mountedOnce,
      getScopes: () => scopes,
    });

    await writeFile(join(output, "failures.json"), JSON.stringify(failures, null, 2));
    assert.equal(
      failures.length,
      0,
      `${failures.length} browser scenarios failed; see ${join(output, "failures.json")}`,
    );
  }
} finally {
  try {
    if (app) await app.close();
  } finally {
    clearTimeout(watchdog);
  }
}
