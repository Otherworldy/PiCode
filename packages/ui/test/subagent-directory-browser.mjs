import assert from "node:assert/strict";
import { build } from "esbuild";
import { _electron as electron } from "playwright-core";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const fixture = join(root, "packages/ui/test/subagent-directory-browser/fixture.tsx");
const tempRoot = process.platform === "win32" ? "D:/tmp" : "/tmp";
await mkdir(tempRoot, { recursive: true });
const output = await mkdtemp(join(tempRoot, "picode-subagent-directory-"));
const shared = JSON.parse(await readFile(join(root, "packages/shared/package.json"), "utf8"));
await build({
  stdin: {
    contents: `import { mount } from ${JSON.stringify(fixture)}; mount();`,
    resolveDir: root,
  },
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
      name: "test-workspace-connection",
      setup(builder) {
        builder.onResolve({ filter: /^@\/v4\/workspaceConnectionRegistry\.js$/ }, () => ({
          path: fixture,
        }));
      },
    },
  ],
  define: {
    "process.env.NODE_ENV": '"production"',
    "import.meta.env": '{"PROD":true,"DEV":false}',
  },
  logLevel: "warning",
});
const html = join(output, "index.html");
await writeFile(html, '<!doctype html><div id="root"></div><script src="fixture.js"></script>');
await writeFile(
  join(output, "main.cjs"),
  `const {app,BrowserWindow}=require('electron');app.whenReady().then(()=>{const win=new BrowserWindow({show:false,webPreferences:{backgroundThrottling:false}});win.loadFile(${JSON.stringify(html)});});`,
);
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({ args: [join(output, "main.cjs")], env, timeout: 15_000 });
try {
  const page = await app.firstWindow({ timeout: 10_000 });
  page.setDefaultTimeout(4_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const run = (method, ...args) =>
    page.evaluate(([method, args]) => window.directoryScenario[method](...args), [method, args]);
  const get = (key) => page.evaluate((key) => window.directoryScenario[key], key);
  const frame = () =>
    page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
  const query = async (index, expected) => {
    await page.waitForFunction((index) => window.directoryScenario.calls.length > index, index);
    const call = (await get("calls"))[index];
    for (const [key, value] of Object.entries(expected))
      assert.equal(call[key], value, `query ${index}: ${key}`);
  };
  const ended = page.getByRole("heading", { name: /^Ended/ });
  const loading = page.getByText("Loading subagents…", { exact: true });
  const empty = page.getByText("No ended subagents", { exact: true });
  const more = page.getByRole("button", { name: "Show 20 more" });
  const retry = page.getByRole("button", { name: "Retry" });
  const labels = (prefix, count) =>
    Array.from({ length: count }, (_, index) => `${prefix}-${index}`);
  await page.goto(pathToFileURL(html).href);
  await ended.waitFor();
  assert.deepEqual(await get("calls"), []);
  await run("project", "A", "one", 1, "original", true);
  await query(0, {
    service: "A",
    sessionId: "one",
    workspaceIdentity: "workspace-A",
    remoteSessionId: "A",
  });
  assert.equal((await get("leases"))[0].remoteSessionId, "A");
  await loading.waitFor();
  assert.equal(await empty.isVisible(), false);
  await page.getByRole("heading", { name: "Running · 1" }).waitFor();
  await run("project", "A", "one", 2);
  await frame();
  await run("project", "A", "one", 3);
  await frame();
  assert.equal((await get("calls")).length, 1);
  await run("reply", 0, 1, 0, []);
  await query(1, { endedCursor: undefined });
  assert.equal(await empty.isVisible(), false);
  await run("fail", 1);
  await retry.waitFor();
  assert.equal(await empty.isVisible(), false);
  await retry.click();
  await query(2, { endedCursor: undefined });
  await run("reply", 2, 3, 42, labels("old", 20), "20");
  await more.click();
  await query(3, { endedCursor: "20" });
  assert.equal(await ended.textContent(), "Ended · 42");
  const scroll = ended.locator("../..");
  await scroll.evaluate((node) => {
    node.style.maxHeight = "150px";
    node.style.overflowY = "auto";
    node.scrollTop = 80;
  });
  const scrollTop = await scroll.evaluate((node) => node.scrollTop);
  assert.ok(scrollTop > 0);
  await run("project", "A", "one", 4);
  await frame();
  await run("reply", 3, 4, 43, labels("mismatch", 20), "40");
  await query(4, { endedCursor: undefined });
  assert.equal(await page.getByText("mismatch-0", { exact: true }).count(), 0);
  await page.getByText("old-0", { exact: true }).waitFor();
  assert.equal(await ended.textContent(), "Ended · 42");
  assert.equal(await scroll.evaluate((node) => node.scrollTop), scrollTop);
  await run("reply", 4, 4, 43, labels("new", 40), "40");
  await query(5, { endedCursor: "40" });
  await run("reply", 5, 5, 44, ["mismatch-tail"], "41");
  await query(6, { endedCursor: undefined });
  assert.equal(await page.getByText("old-0", { exact: true }).count(), 1);
  await run("reply", 6, 5, 44, labels("fresh", 42), "42");
  await page.getByText("fresh-41", { exact: true }).waitFor();
  assert.equal(await ended.textContent(), "Ended · 44");
  await page
    .getByRole("button")
    .filter({ has: page.getByText("fresh-0", { exact: true }) })
    .click();
  assert.equal((await get("opens"))[0].remoteSessionId, "A");

  await run("project", "A", "one", 6);
  await query(7, { service: "A", sessionId: "one" });
  await run("show", "A", "two");
  await frame();
  assert.equal((await get("calls")).length, 8);
  await run("project", "A", "two", 6);
  await query(8, { service: "A", sessionId: "two" });
  await run("show", "B", "two");
  await run("project", "B", "two", 6);
  await query(9, { service: "B", sessionId: "two", remoteSessionId: "B" });
  await run("reply", 7, 6, 1, ["late-one"]);
  await run("fail", 8);
  await frame();
  assert.equal(await retry.isVisible(), false);
  await loading.waitFor();
  await run("replaceService", "B");
  await query(10, { service: "B-new", remoteSessionId: "B" });
  await run("project", "B", "two", 6, "replayed");
  await query(11, { service: "B-new", remoteSessionId: "B" });
  await run("reply", 11, 0, 0, []);
  await empty.waitFor();
  await run("reply", 9, 6, 1, ["late-endpoint"]);
  await run("reply", 10, 6, 1, ["late-connection"]);
  await frame();
  assert.equal(await ended.textContent(), "Ended · 0");
  assert.equal(await page.getByText(/^late-/).count(), 0);
  await run("project", "B", "two", 6, "replayed", false, true);
  await retry.waitFor();
  assert.equal(await ended.textContent(), "Ended · 0");
  await retry.click();
  await query(12, { service: "B-new", endedCursor: undefined });
  await run("project", "B", "two", 6, "replayed");
  await run("reply", 12, 0, 0, []);
  await empty.waitFor();
  await run("project", "B", "two", 7, "replayed");
  await query(13, { service: "B-new" });
  await run("close");
  await run("fail", 13);
  await frame();
  assert.deepEqual(errors, []);
  console.log("PASS subagent directory: coalescing, versioned pages, retry, and scoped reads");
} finally {
  await app.close();
}
