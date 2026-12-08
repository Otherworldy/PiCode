/* oxlint-disable eslint(max-lines) -- 同一桌面实例运行连续的全屏及退出场景。 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { _electron as electron } from "playwright-core";

const [mode, executable, ...extra] = process.argv.slice(2);
assert(
  ["--baseline", "--regression"].includes(mode) && extra.length === 0,
  "Usage: node packages/desktop/scripts/embedded-browser-fullscreen-e2e.mjs --baseline|--regression [PiCode.exe|--from-build]",
);
const desktop = resolve(fileURLToPath(new URL("..", import.meta.url)));
const fromBuild = executable === "--from-build";
const executablePath = fromBuild
  ? createRequire(import.meta.url)("electron")
  : executable
    ? resolve(executable)
    : fileURLToPath(new URL("../dist/win-unpacked/PiCode.exe", import.meta.url));
const tempBase = "D:/tmp";
const timeout = 8_000;

function fixture(path) {
  if (path === "/iframe") {
    return `<!doctype html><title>Iframe fullscreen fixture</title>
      <script>window.probe = {};</script><iframe src="/frame" width="300" height="260" allowfullscreen></iframe>`;
  }
  return `<!doctype html><meta charset="utf-8"><title>Fullscreen ${path}</title>
    <button id="request">Request fullscreen</button>
    <button id="video-request">Fullscreen video</button>
    <div id="clip" style="width:220px;height:220px;overflow:hidden;position:relative">
      <div id="box" tabindex="0" style="width:160px;height:90px;background:teal">Fullscreen target</div>
      <video id="video" width="160" height="90" muted playsinline></video>
    </div>
    <script>
      window.probe = { enabled: document.fullscreenEnabled, status: 'idle', changes: [] };
      document.addEventListener('fullscreenchange', () => probe.changes.push(document.fullscreenElement?.id ?? null));
      async function request(target) {
        probe.activation = navigator.userActivation.isActive;
        probe.status = 'pending';
        delete probe.error;
        try {
          await target.requestFullscreen();
          probe.status = 'fulfilled';
        } catch (error) {
          probe.status = 'rejected';
          probe.error = error.name + ': ' + error.message;
        }
      }
      const box = document.querySelector('#box');
      const video = document.querySelector('#video');
      document.querySelector('#request').onclick = () => request(box);
      document.querySelector('#video-request').onclick = async () => {
        if (!video.srcObject) {
          const canvas = document.createElement('canvas');
          canvas.width = 160;
          canvas.height = 90;
          const context = canvas.getContext('2d');
          let frame = 0;
          const draw = () => {
            context.fillStyle = frame++ % 2 ? 'blue' : 'teal';
            context.fillRect(0, 0, 160, 90);
          };
          draw();
          video.srcObject = canvas.captureStream(20);
          setInterval(draw, 50);
          await video.play();
        }
        await request(video);
      };
      window.metrics = (id) => {
        const target = document.getElementById(id);
        const { x, y, width, height } = target.getBoundingClientRect();
        return {
          x, y, width, height, vw: innerWidth, vh: innerHeight,
          parent: target.parentElement.id,
          centered: document.elementFromPoint(innerWidth / 2, innerHeight / 2) === target,
          time: video.currentTime, paused: video.paused,
        };
      };
      if (location.pathname === '/auto') request(box);
    </script>`;
}

const server = createServer((req, res) => {
  const path = req.url;
  if (!req.headers.host?.startsWith("127.0.0.1:") || !path.startsWith("/")) {
    res.writeHead(404).end();
    return;
  }
  if (path === "/aborted") {
    res.writeHead(204).end();
    return;
  }
  if (path === "/policy") res.setHeader("Permissions-Policy", "fullscreen=()");
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(fixture(path));
});
server.on("connect", (_req, socket) => socket.destroy());
await mkdir(tempBase, { recursive: true });
const root = await mkdtemp(join(tempBase, "picode-embedded-fullscreen-"));
let app;
try {
  await new Promise((done, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", done);
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const home = join(root, "profile");
  const workspacePath = join(root, "workspace");
  const settings = join(home, ".PiCode", "v2");
  const isolated = {
    HOME: home,
    USERPROFILE: home,
    APPDATA: join(root, "appdata"),
    LOCALAPPDATA: join(root, "localappdata"),
    TEMP: join(root, "temp"),
    TMP: join(root, "temp"),
    PI_CODING_AGENT_DIR: join(root, "agent"),
    ZCODE_HOME: join(home, ".PiCode"),
    ZCODE_DATA_BASE_DIR: home,
    ZCODE_DESKTOP_HOME_DIR: home,
    ZCODE_DESKTOP_USER_DATA_DIR: join(root, "electron"),
    ZCODE_DESKTOP_APPLICATION_NAME: "PiCode Fullscreen E2E",
    ZCODE_DISABLE_FIXED_REMOTE_DEBUGGING_PORT: "1",
  };
  await mkdir(settings, { recursive: true });
  await mkdir(workspacePath, { recursive: true });
  await writeFile(
    join(settings, "setting.json"),
    JSON.stringify({
      lastWorkspaceSession: [{ kind: "local", workspacePath, workspacePurpose: "project" }],
      lastActiveTabIndex: 0,
    }),
  );
  const env = { ...process.env, ...isolated };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  env.NODE_ENV = "production";
  env.ELECTRON_ENABLE_LOGGING = "1";
  const proxy = server.address().port;
  app = await electron.launch({
    executablePath,
    cwd: fromBuild ? desktop : undefined,
    // Prevent packaged startup traffic from reaching real sites. Fixtures use Chromium's loopback bypass.
    args: [
      ...(fromBuild ? [desktop] : []),
      `--proxy-server=http://127.0.0.1:${proxy}`,
      "--disable-background-networking",
    ],
    env,
    timeout: 25_000,
  });
  const page = await app.firstWindow({ timeout: 15_000 });
  page.setDefaultTimeout(timeout);
  const host = await app.browserWindow(page);
  const address = page.getByTestId("browser-address-input").filter({ visible: true });
  const addTab = page.locator("[data-side-pane-add-tab-trigger]");
  const browserLauncher = page.locator('[data-side-pane-open-tab-item="browser"]');
  await page.getByTestId("composer-workspace-trigger").filter({ hasText: "workspace" }).waitFor();
  if (!(await addTab.or(browserLauncher).isVisible())) {
    await page.getByTestId("side-pane-toggle").click();
  }
  await addTab.or(browserLauncher).waitFor();
  if (await browserLauncher.isVisible()) {
    await browserLauncher.click();
  } else {
    await addTab.click();
    await page.locator('[data-side-pane-add-item="browser"]').click();
  }
  await address.waitFor();

  async function navigate(path) {
    const url = origin + path;
    await address.click();
    await address.press("ControlOrMeta+a");
    await page.keyboard.insertText(url);
    assert.equal(await address.inputValue(), url);
    await address.press("Enter");
    try {
      await until(`guest ready at ${path}`, () =>
        guestEval(url, "Boolean(window.probe)", true).catch(() => false),
      );
    } catch (error) {
      const guests = await app.evaluate(({ webContents }) =>
        webContents
          .getAllWebContents()
          .filter((wc) => wc.getType() === "webview")
          .map((wc) => wc.getURL()),
      );
      console.error("Navigation diagnostic", { guests, address: await address.inputValue() });
      throw error;
    }
    return url;
  }

  const guestEval = (url, script, waitForIdle = false) =>
    app.evaluate(
      ({ webContents }, { url, script, waitForIdle }) => {
        const guest = webContents
          .getAllWebContents()
          .find((wc) => wc.getType() === "webview" && wc.getURL() === url);
        if (!guest) throw new Error(`Guest missing for ${url}`);
        if (waitForIdle && guest.isLoadingMainFrame()) return false;
        return Promise.race([
          guest.executeJavaScript(script),
          new Promise((_, reject) =>
            setTimeout(() => reject(new Error(`Guest script timed out at ${url}`)), 1500).unref(),
          ),
        ]);
      },
      { url, script, waitForIdle },
    );
  const exit = page.getByTestId("browser-exit-fullscreen").filter({ visible: true });
  const guestState = (url) =>
    guestEval(url, `({ ...probe, element: document.fullscreenElement?.id ?? null })`);
  async function guestInput(url, action) {
    await app.evaluate(
      async ({ BrowserWindow, webContents }, { url, action }) => {
        const guest = webContents
          .getAllWebContents()
          .find((wc) => wc.getType() === "webview" && wc.getURL() === url);
        if (!guest) throw new Error(`Guest missing for ${url}`);
        guest.focus();
        if (action === "Escape") {
          const owner = guest.hostWebContents;
          if (owner) BrowserWindow.fromWebContents(owner)?.focus();
          for (let attempt = 0; attempt < 20 && !guest.isFocused(); attempt++) {
            guest.focus();
            await new Promise((done) => setTimeout(done, 50));
          }
          if (!guest.isFocused()) throw new Error("Guest did not acquire focus");
          guest.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
          guest.sendInputEvent({ type: "keyUp", keyCode: "Escape" });
          return;
        }
        const point = await guest.executeJavaScript(`(() => {
        const frame = document.querySelector('iframe');
        const button = (frame?.contentDocument ?? document).querySelector(${JSON.stringify(action)});
        const rect = button.getBoundingClientRect();
        const outer = frame?.getBoundingClientRect();
        return {
          x: Math.round(rect.x + rect.width / 2 + (outer ? outer.x + frame.clientLeft : 0)),
          y: Math.round(rect.y + rect.height / 2 + (outer ? outer.y + frame.clientTop : 0)),
        };
      })()`);
        guest.sendInputEvent({ type: "mouseDown", ...point, button: "left", clickCount: 1 });
        guest.sendInputEvent({ type: "mouseUp", ...point, button: "left", clickCount: 1 });
      },
      { url, action },
    );
  }
  const hostState = async () => ({
    nativeFullscreen: await host.evaluate((win) => win.isFullScreen()),
    hostFullscreenElement: await page.evaluate(() => document.fullscreenElement?.tagName ?? null),
  });
  async function report(label, url) {
    const before = await hostState();
    const guest = await guestState(url);
    const addressClick = await address.click({ timeout: 1_500 }).then(
      () =>
        address.evaluate((input) => ({ clicked: true, focused: document.activeElement === input })),
      (error) => ({ clicked: false, focused: false, error: error.message.split("\n")[0] }),
    );
    const observation = {
      mode,
      label,
      ...before,
      guest,
      addressClick,
      afterClick: await hostState(),
    };
    console.log(JSON.stringify(observation));
    return observation;
  }

  const windowed = { nativeFullscreen: false, hostFullscreenElement: null };
  assert.deepEqual(await hostState(), windowed, "initial window mode");
  const auto = await navigate("/auto");
  // Observe the original packaged behavior even when the request never settles.
  if (mode === "--baseline") await delay(750);
  const firstScreen = await report("first-screen automatic request", auto);
  if (mode === "--regression") {
    assert.deepEqual(
      firstScreen.afterClick,
      windowed,
      "first-screen request must leave the host windowed",
    );
    assert.equal(firstScreen.nativeFullscreen, false);
    assert.equal(firstScreen.hostFullscreenElement, null);
    assert.equal(firstScreen.addressClick.focused, true);
    await until("first-screen standard request to settle", async () => {
      return ["fulfilled", "rejected"].includes((await guestState(auto)).status);
    });
    assert.deepEqual(await hostState(), windowed);
    const url = await navigate("/element");
    console.log("PASS first-screen isolation and address interaction");
    assert.equal((await guestState(url)).enabled, true, "initial fullscreenEnabled");
    const metrics = (targetUrl, id) => guestEval(targetUrl, `metrics(${JSON.stringify(id)})`);
    const layout = ({ x, y, width, height, parent }) => ({ x, y, width, height, parent });

    async function enter(targetUrl, id, trigger, expectedHost = windowed) {
      const before = await guestState(targetUrl);
      const original = layout(await metrics(targetUrl, id));
      console.log(`Requesting ${id} at ${targetUrl}`);
      await trigger();
      console.log(`Request sent for ${id}`);
      await until(`${id} request and fullscreenchange`, async () => {
        const state = await guestState(targetUrl);
        return state.status === "fulfilled" && state.changes.length > before.changes.length;
      });
      const state = await guestState(targetUrl);
      assert.equal(state.element, id);
      assert.deepEqual(state.changes, [...before.changes, id]);
      const visible = await metrics(targetUrl, id);
      assert.ok(Math.abs(visible.x) <= 1 && Math.abs(visible.y) <= 1, JSON.stringify(visible));
      assert.ok(
        Math.abs(visible.width - visible.vw) <= 1 && Math.abs(visible.height - visible.vh) <= 1,
        JSON.stringify(visible),
      );
      assert.equal(visible.centered, true);
      assert.equal(visible.parent, original.parent);
      await exit.waitFor();
      assert.deepEqual(await hostState(), expectedHost);
      return { original, changes: state.changes };
    }

    async function left(targetUrl, id, entry, expectedHost = windowed) {
      await until(`${id} exit and fullscreenchange`, async () => {
        const state = await guestState(targetUrl);
        return state.element === null && state.changes.length > entry.changes.length;
      });
      assert.deepEqual((await guestState(targetUrl)).changes, [...entry.changes, null]);
      assert.deepEqual(layout(await metrics(targetUrl, id)), entry.original);
      await exit.waitFor({ state: "hidden" });
      assert.deepEqual(await hostState(), expectedHost);
    }

    const enterBox = (targetUrl = url, expectedHost = windowed) =>
      enter(targetUrl, "box", () => guestInput(targetUrl, "#request"), expectedHost);
    await address.focus();
    await until("guest activation to expire", () =>
      guestEval(url, "!navigator.userActivation.isActive"),
    );
    const automatic = await enter(url, "box", () => guestEval(url, "void request(box)"));
    assert.equal((await guestState(url)).activation, false);
    assert.equal(await address.evaluate((input) => document.activeElement === input), true);
    await address.fill("address remains editable");
    await exit.click();
    await left(url, "box", automatic);
    console.log("PASS ready automatic request, address focus and toolbar exit");

    const video = await enter(url, "video", () => guestInput(url, "#video-request"));
    const playingAt = (await metrics(url, "video")).time;
    await until("video playback while fullscreen", async () => {
      const state = await metrics(url, "video");
      return !state.paused && state.time > playingAt;
    });
    await guestEval(url, "document.exitFullscreen()");
    await left(url, "video", video);
    assert.equal((await metrics(url, "video")).paused, false);
    console.log("PASS playing video and webpage exit");

    const toolbarEsc = await enterBox();
    await address.click();
    await address.press("Escape");
    await left(url, "box", toolbarEsc);
    const guestEsc = await enterBox();
    await guestInput(url, "Escape");
    await left(url, "box", guestEsc);
    console.log("PASS Escape with toolbar and guest focus");

    const togglePane = page.getByTestId("side-pane-toggle");
    const collapsed = await enterBox();
    await togglePane.click();
    await exit.waitFor({ state: "hidden" });
    await until("collapsed guest to exit", async () => (await guestState(url)).element === null);
    await guestEval(url, "void request(box)");
    await until(
      "hidden guest request to reject",
      async () => (await guestState(url)).status === "rejected",
    );
    await togglePane.click();
    await left(url, "box", collapsed);
    const responsiveButton = page
      .getByTestId("browser-responsive-button")
      .filter({ visible: true });
    await responsiveButton.click();
    const responsive = await enter(url, "box", () => guestEval(url, "void request(box)"));
    await exit.click();
    await left(url, "box", responsive);
    await responsiveButton.click();
    console.log("PASS collapsed guest rejection, reopening and responsive viewport");

    const selectedTab = page.locator("[data-side-pane-tab-id][data-active]");
    const tabId = await selectedTab.getAttribute("data-side-pane-tab-id");
    assert.ok(tabId);
    await addTab.click();
    await page.locator('[data-side-pane-add-item="browser"]').click();
    const other = await navigate("/other");
    const otherTabId = await selectedTab.getAttribute("data-side-pane-tab-id");
    assert.ok(otherTabId && otherTabId !== tabId);
    const tab = (id) => page.locator(`[data-side-pane-tab-id=${JSON.stringify(id)}]`);
    await tab(tabId).click();
    const switched = await enterBox();
    await tab(otherTabId).click();
    await exit.waitFor({ state: "hidden" });
    assert.equal((await guestState(other)).element, null);
    await tab(tabId).click();
    await left(url, "box", switched);
    await enterBox();
    const next = `${origin}/next`;
    await guestEval(url, `void setTimeout(() => location.assign(${JSON.stringify(next)}))`);
    await until("linked page to load", () =>
      guestEval(next, "Boolean(window.probe)", true).catch(() => false),
    );
    await exit.waitFor({ state: "hidden" });
    assert.equal((await guestState(next)).element, null);
    const backButton = page.getByTestId("browser-back-button").filter({ visible: true });
    await backButton.click();
    try {
      await until("previous page to restore", () =>
        guestEval(url, "Boolean(window.probe)", true).catch(() => false),
      );
    } catch (error) {
      console.error(
        await app.evaluate(({ webContents }) =>
          webContents
            .getAllWebContents()
            .filter((wc) => wc.getType() === "webview")
            .map((wc) => ({
              url: wc.getURL(),
              index: wc.navigationHistory.getActiveIndex(),
              history: wc.navigationHistory.getAllEntries().map((entry) => entry.url),
            })),
        ),
      );
      throw error;
    }
    assert.equal((await guestState(url)).element, null);
    const back = await enter(url, "box", () => guestEval(url, "void request(box)"));
    await exit.click();
    await left(url, "box", back);
    const aborted = await enter(url, "box", () => guestEval(url, "void request(box)"));
    await guestEval(url, "void setTimeout(() => location.assign('/aborted'))");
    await left(url, "box", aborted);
    const afterAbort = await enter(url, "box", () => guestEval(url, "void request(box)"));
    await exit.click();
    await left(url, "box", afterAbort);
    console.log(
      "PASS tab switching, cross-document navigation, history return and aborted navigation",
    );

    const policy = await navigate("/policy");
    assert.equal((await guestState(policy)).enabled, false);
    await guestInput(policy, "#request");
    await until("policy rejection", async () => (await guestState(policy)).status === "rejected");
    assert.deepEqual(await hostState(), windowed);

    const frame = await navigate("/iframe");
    const frameState = () =>
      guestEval(frame, "document.querySelector('iframe').contentWindow.probe");
    await until("iframe page script", async () => Boolean(await frameState()));
    await app.evaluate(({ webContents }, url) => {
      const guest = webContents
        .getAllWebContents()
        .find((wc) => wc.getType() === "webview" && wc.getURL() === url);
      const child = guest?.mainFrame.frames[0];
      if (!child) throw new Error("Missing iframe");
      return child.executeJavaScript("void request(box)", true);
    }, frame);
    await until(
      "activated native iframe request",
      async () => (await frameState()).activation === true,
    );
    // Electron may leave the denied native Promise pending, so observe its state without requiring settlement.
    await delay(750);
    const nativeRequest = await frameState();
    assert.ok(
      ["pending", "rejected"].includes(nativeRequest.status),
      JSON.stringify(nativeRequest),
    );
    assert.deepEqual(nativeRequest.changes, []);
    assert.deepEqual(await hostState(), windowed);
    await address.click();
    assert.equal(await address.evaluate((input) => document.activeElement === input), true);
    await exit.waitFor({ state: "hidden" });
    console.log(JSON.stringify({ label: "PASS native iframe isolation", nativeRequest }));

    const nativePage = await navigate("/native");
    const toggleAppFullscreen = () =>
      app.evaluate(({ Menu, BrowserWindow }) => {
        const win = BrowserWindow.getFocusedWindow();
        const item = Menu.getApplicationMenu()
          ?.items.flatMap((entry) => entry.submenu?.items ?? [])
          .find((entry) => entry.role?.toLowerCase() === "togglefullscreen");
        if (!item || !win)
          throw new Error("Native fullscreen menu item or focused app window missing");
        item.click({}, win, win.webContents);
      });
    await toggleAppFullscreen();
    await until("native fullscreen menu entry", async () => (await hostState()).nativeFullscreen);
    const nativeFullscreen = { nativeFullscreen: true, hostFullscreenElement: null };
    const nativeEntry = await enter(
      nativePage,
      "box",
      () => guestEval(nativePage, "void request(box)"),
      nativeFullscreen,
    );
    await guestEval(nativePage, "document.exitFullscreen()");
    await left(nativePage, "box", nativeEntry, nativeFullscreen);
    await toggleAppFullscreen();
    await until("native fullscreen menu exit", async () => !(await hostState()).nativeFullscreen);
    assert.deepEqual(await hostState(), windowed);
    console.log("PASS app menu native fullscreen remains independent of page entry and exit");
    const composer = page.getByTestId("v4-composer-input");
    await composer.click();
    await page.keyboard.insertText("Local fullscreen fixture");
    assert.match(await composer.innerText(), /Local fullscreen fixture/);
    // 通过生产 IPC 挂载后台 Agent 页签，模拟截图准备和释放。
    const owner = {
      workspaceKey: workspacePath,
      sessionId: "fullscreen-fixture-background-session",
      browserId: "iab:fullscreen-fixture",
      browserGeneration: 1,
      tabId: "browser:fullscreen-fixture",
    };
    const sendHost = (channel, payload) =>
      host.evaluate((win, input) => win.webContents.send(input.channel, input.payload), {
        channel,
        payload,
      });
    await sendHost("zcode:browser-view-ready", owner);
    const agentTab = page.locator('[data-browser-use-tab-id="browser:fullscreen-fixture"]');
    const agentView = agentTab.getByTestId("browser-webview");
    await agentView.waitFor({ state: "attached" });
    const webContentsId = await until("Agent guest to attach", () =>
      agentView.evaluate((view) => {
        try {
          return view.getURL() === "about:blank" && view.getWebContentsId();
        } catch {
          return false;
        }
      }),
    );
    const runAgentPage = (script) =>
      app.evaluate(
        ({ webContents }, input) =>
          webContents.fromId(input.webContentsId).executeJavaScript(input.script),
        {
          webContentsId,
          script,
        },
      );
    const lease = { ...owner, webContentsId, requestId: "fullscreen-fixture-screenshot" };
    await sendHost("zcode:browser-view-screenshot-surface-prepare", {
      ...lease,
      viewport: { width: 640, height: 320 },
      viewportMode: "emulated",
    });
    const preparing = agentTab.and(
      page.locator('[data-browser-screenshot-surface-state="preparing"]'),
    );
    await preparing.waitFor({ state: "attached" });
    assert.equal(await preparing.getAttribute("inert"), "");
    assert.deepEqual(
      await runAgentPage(`(async () => {
      const target = document.body.appendChild(document.createElement('div'));
      const result = await target.requestFullscreen().then(() => 'fulfilled', error => error.name);
      return [result, document.fullscreenElement === null];
    })()`),
      ["TypeError", true],
    );
    assert.deepEqual(await hostState(), windowed);
    await exit.waitFor({ state: "hidden" });
    await sendHost("zcode:browser-view-screenshot-surface-release", lease);
    await preparing.waitFor({ state: "detached" });
    await sendHost("zcode:browser-view-suspend", {
      ...owner,
      generation: 1,
      residency: "suspended",
    });
    await agentView.waitFor({ state: "detached" });
    await sendHost("zcode:browser-view-restore", {
      ...owner,
      generation: 2,
      residency: "restoring",
    });
    await agentView.waitFor({ state: "attached" });
    const restoredId = await until("restored guest", () =>
      agentView.evaluate((view) => {
        try {
          return view.getWebContentsId();
        } catch {
          return false;
        }
      }),
    );
    assert.notEqual(restoredId, webContentsId);
    assert.deepEqual(await hostState(), windowed);
    await exit.waitFor({ state: "hidden" });
    console.log(
      "PASS Agent renderer tab, hidden screenshot surface and guest residency replacement",
    );
  }
} catch (error) {
  console.error(error);
  throw error;
} finally {
  await app?.close().catch(() => app.process().kill());
  await new Promise((done) => {
    server.close(done);
    server.closeAllConnections();
  });
  await rm(root, { recursive: true, force: true, maxRetries: 5 });
}

async function until(description, read) {
  const end = Date.now() + timeout;
  do {
    const result = await read();
    if (result) return result;
    await delay(50);
  } while (Date.now() < end);
  assert.fail(`Timed out waiting for ${description}`);
}
