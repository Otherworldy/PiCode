import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { _electron as electron } from "playwright-core";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const tempRoot = process.platform === "win32" ? "D:/tmp" : "/tmp";
await mkdir(tempRoot, { recursive: true });
const dir = await mkdtemp(join(tempRoot, "picode-session-menu-"));
let app;
try {
  const shared = JSON.parse(await readFile(join(root, "packages/shared/package.json"), "utf8"));
  const sdk = join(root, "apps/picode-cli/packages/plugin-sdk/src/index.ts");
  const bundle = {
    entryPoints: [fileURLToPath(new URL("./native-plugin-session-menu-fixture.tsx", import.meta.url))],
    bundle: true,
    platform: "browser",
    format: "iife",
    jsx: "automatic",
    alias: {
      "@": join(root, "packages/ui/src"),
      "@picode/plugin-sdk": sdk,
      ...Object.fromEntries(
        Object.entries(shared.exports).map(([key, path]) => [
          `@picode/shared${key === "." ? "" : key.slice(1)}`,
          resolve(root, "packages/shared", path),
        ]),
      ),
    },
    define: {
      "import.meta.env": '{"DEV":false,"PROD":true}',
      "process.env.NODE_ENV": '"production"',
    },
  };
  const writeFixture = (name) => writeFile(
    join(dir, `${name}.html`),
    `<!doctype html><meta charset="utf-8"><div id="root"></div><script src="${name}.js"></script>`,
  );
  await build({ ...bundle, outfile: join(dir, "default.js") });
  await writeFixture("default");
  await build({
    ...bundle,
    outfile: join(dir, "candidate.js"),
    plugins: [{
      name: "session-menu-candidate-catalog",
      setup(build) {
        build.onResolve({ filter: /^@picode\/plugin-sdk$/ }, (args) => {
          if (args.importer.endsWith("NativePluginSessionMenuItems.tsx")) {
            return { path: "catalog", namespace: "session-menu-candidate" };
          }
        });
        build.onLoad({ filter: /^catalog$/, namespace: "session-menu-candidate" }, () => ({
          resolveDir: root,
          contents: `
            import * as catalog from ${JSON.stringify(sdk)};
            export { PLUGIN_UI_SESSION_MENU_OPEN_DETAILS } from ${JSON.stringify(sdk)};
            const enable = (descriptor) => descriptor && { ...descriptor, supported: true };
            export const getPluginUiSlot = (id) => id === "session.menu"
              ? enable(catalog.getPluginUiSlot(id)) : catalog.getPluginUiSlot(id);
            export const getPluginUiCapability = (id) => id === catalog.PLUGIN_UI_SESSION_MENU_OPEN_DETAILS
              ? enable(catalog.getPluginUiCapability(id)) : catalog.getPluginUiCapability(id);
          `,
        }));
      },
    }],
  });
  await writeFixture("candidate");
  await writeFile(
    join(dir, "main.cjs"),
    `
    const { app, BrowserWindow } = require('electron');
    app.setPath('userData', ${JSON.stringify(join(dir, "profile"))});
    app.whenReady().then(() => new BrowserWindow({ show: false }).loadFile(${JSON.stringify(join(dir, "default.html"))}));
  `,
  );
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({ args: [join(dir, "main.cjs")], env, timeout: 20_000 });
  const page = await app.firstWindow({ timeout: 20_000 });
  page.setDefaultTimeout(8_000);
  const action = page.getByRole("menuitem", { name: /Plugin details/ });
  const row = (identity) => page.getByTestId(`workspace-${identity}`);
  const calls = () => page.evaluate(() => window.sessionMenuCalls);
  const target = (identity) => ({
    sessionId: "same-id",
    workspacePath: "/shared/path",
    workspaceIdentity: `workspace-${identity}`,
  });
  const details = (identity) => ({
    kind: "openDetails",
    target: target(identity),
    actionHandle: `details-workspace-${identity}`,
  });

  const rename = page.getByRole("menuitem", { name: "taskList.rename" });
  const defaultUrl = page.url();
  for (const url of [defaultUrl, `${defaultUrl}?grouped`]) {
    await page.goto(url);
    await row("a").click({ button: "right" });
    await rename.waitFor();
    assert.equal(await action.count(), 0);
    assert.deepEqual(await calls(), []);
    await rename.click();
    assert.deepEqual(await calls(), []);
  }
  console.log("session.menu default list and grouped menus passed");

  await page.goto(new URL("candidate.html", defaultUrl).href);
  await row("a").waitFor();
  assert.deepEqual(await calls(), []);
  await row("a").click({ button: "right" });
  await action.waitFor();
  assert.deepEqual(await calls(), [{ kind: "list", target: target("a") }]);
  await action.dispatchEvent("click");
  assert.equal((await calls()).filter(({ kind }) => kind === "openDetails").length, 0);
  await row("a").click({ button: "right" });
  await action.focus();
  await page.keyboard.press("Enter");
  assert.deepEqual(
    (await calls()).filter(({ kind }) => kind === "openDetails"),
    [details("a")],
  );
  assert.equal(await row("b").getAttribute("aria-pressed"), "true");
  assert.deepEqual(
    JSON.parse(await page.locator("body").getAttribute("data-session-menu-navigation")),
    {
      pluginId: "fixture",
      installIdentity: "a".repeat(64),
      workspacePath: "/shared/path",
      workspaceIdentity: "workspace-a",
    },
  );

  await page.setViewportSize({ width: 320, height: 430 });
  const touch = await page.context().newCDPSession(page);
  await touch.send("Emulation.setTouchEmulationEnabled", { enabled: true });
  const box = await row("b").boundingBox();
  assert.ok(box);
  await touch.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: box.x + 4, y: box.y + 4 }],
  });
  await action.waitFor();
  await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  assert.deepEqual(
    (await calls()).filter(({ kind }) => kind === "openDetails"),
    [details("a")],
  );
  const tap = await action.boundingBox();
  assert.ok(tap && tap.x >= 0 && tap.x + tap.width <= 320);
  await touch.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: tap.x + tap.width / 2, y: tap.y + tap.height / 2 }],
  });
  await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await page.waitForFunction(
    () => window.sessionMenuCalls.filter(({ kind }) => kind === "openDetails").length === 2,
  );
  assert.deepEqual(
    (await calls()).filter(({ kind }) => kind === "openDetails"),
    [details("a"), details("b")],
  );

  const fixtureUrl = page.url();
  await page.goto(`${fixtureUrl}?delay`);
  await row("a").click({ button: "right" });
  await page.waitForFunction(() => window.sessionMenuCalls.length === 1);
  await page.keyboard.press("Escape");
  await row("b").click({ button: "right" });
  await action.waitFor();
  await page.evaluate(() => window.finishSessionMenuList());
  await action.click();
  assert.deepEqual(
    (await calls()).filter(({ kind }) => kind === "openDetails"),
    [details("b")],
  );

  const openCalls = async () => (await calls()).filter(({ kind }) => kind === "openDetails");

  await page.goto(`${fixtureUrl}?grouped`);
  await row("a").click({ button: "right" });
  await action.waitFor();
  const groupedTarget = { ...target("a"), remoteSessionId: "fixture-remote" };
  assert.deepEqual(await calls(), [{ kind: "list", target: groupedTarget }]);
  await action.click();
  assert.deepEqual(await openCalls(), [{ ...details("a"), target: groupedTarget }]);

  await page.goto(`${fixtureUrl}?delay`);
  await row("a").click({ button: "right" });
  await page.waitForFunction(() => window.sessionMenuCalls.length === 1);
  await page.evaluate(() => window.replaceSessionMenuPort());
  await page.waitForFunction(() => window.sessionMenuCalls.length === 2);
  await page.evaluate(() => window.finishSessionMenuList());
  await rename.waitFor();
  assert.deepEqual(await calls(), [
    { kind: "list", target: target("a") },
    { kind: "replacement-list", target: target("a") },
  ]);
  assert.equal(await action.count(), 0);

  await page.goto(`${fixtureUrl}?deny-list`);
  await row("a").click({ button: "right" });
  await page.waitForFunction(() => window.sessionMenuCalls.length === 1);
  await rename.waitFor();
  assert.equal(await action.count(), 0);
  assert.deepEqual(await calls(), [{ kind: "list", target: target("a") }]);

  await page.goto(fixtureUrl);
  await row("a").click({ button: "right" });
  await action.waitFor();
  await page.evaluate(() => window.revokeSessionMenuAction());
  await action.click();
  await page.locator("#zcode-toast-host").waitFor({ state: "attached" });
  assert.deepEqual(await openCalls(), [details("a")]);
  assert.equal(await page.locator("body").getAttribute("data-opened-plugin-details"), null);
  assert.equal(await page.locator("body").getAttribute("data-session-menu-navigation"), null);

  await page.goto(`${fixtureUrl}?wrong-receipt`);
  await row("a").click({ button: "right" });
  await action.waitFor();
  await action.click();
  await page.locator("#zcode-toast-host").waitFor({ state: "attached" });
  assert.deepEqual(await openCalls(), [details("a")]);
  assert.equal(await page.locator("body").getAttribute("data-session-menu-navigation"), null);

  await page.goto(`${fixtureUrl}?port=off`);
  await row("a").click({ button: "right" });
  await rename.waitFor();
  assert.equal(await action.count(), 0);
  assert.deepEqual(await calls(), []);
  console.log("session.menu candidate browser fixture passed");
} finally {
  await app?.close();
  await rm(dir, { recursive: true, force: true });
}
