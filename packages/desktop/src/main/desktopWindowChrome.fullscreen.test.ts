import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import type { Input, WebPreferences } from "electron";
import { DEFAULT_ZCODE_ENDPOINT_ORIGIN, EmbeddedBrowserFullscreenChannels } from "@picode/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EMBEDDED_BROWSER_PARTITION } from "./browserDataManager.js";
import { createBrowserWindow } from "./desktopWindowChrome.js";
import { initializeEmbeddedBrowserSession } from "./embeddedBrowserSession.js";

const mocks = vi.hoisted(() => ({
  fromPartition: vi.fn(),
  hasSwitch: vi.fn(),
  configureGuest: vi.fn(),
  attachGuest: vi.fn(),
}));

vi.mock("electron", () => ({
  app: { commandLine: { hasSwitch: mocks.hasSwitch } },
  session: { fromPartition: mocks.fromPartition },
  screen: { getPrimaryDisplay: () => ({ workAreaSize: { width: 1600, height: 900 } }) },
  BrowserWindow: class extends EventEmitter {
    webContents = Object.assign(new EventEmitter(), {
      id: 1,
      setZoomFactor: vi.fn(),
      send: vi.fn(),
    });
    isDestroyed = () => false;
    setWindowButtonPosition = vi.fn();
  },
}));
vi.mock("./desktopHostProcess.js", () => ({ loadWindow: vi.fn() }));
vi.mock("./browserDataManager.js", async (importOriginal) => {
  const { EMBEDDED_BROWSER_PARTITION } =
    await importOriginal<typeof import("./browserDataManager.js")>();
  return { EMBEDDED_BROWSER_PARTITION };
});
vi.mock("./pluginSandbox/index.js", () => ({
  isPluginSandboxSrc: (src: string) => src.startsWith("zcode-plugin-sandbox://"),
  getPluginSandboxHost: () => mocks,
}));

const CODING_PLAN_PARTITION = "persist:zcode-coding-plan";
const codingPlanUrl = `${DEFAULT_ZCODE_ENDPOINT_ORIGIN}/coding-plan?embedded=app`;

function createHarness() {
  const win = createBrowserWindow({ iconPath: "", preloadPath: "", logger: { warn: vi.fn() } });
  function willAttach(params: Record<string, string>, prefs: WebPreferences) {
    const event = { preventDefault: vi.fn() };
    win.webContents.emit("will-attach-webview", event, prefs, params);
    return event;
  }
  function didAttach() {
    const guest = Object.assign(new EventEmitter(), {
      send: vi.fn(),
      setWindowOpenHandler: vi.fn(),
      isDestroyed: vi.fn(() => false),
      isFocused: vi.fn(() => false),
      focusedFrame: { send: vi.fn() },
    });
    win.webContents.emit("did-attach-webview", {}, guest);
    return guest;
  }
  return { willAttach, didAttach };
}

function pressKey(guest: EventEmitter, overrides: Partial<Input> = {}) {
  const event = { preventDefault: vi.fn() };
  guest.emit("before-input-event", event, {
    type: "keyDown",
    key: "Escape",
    code: "Escape",
    modifiers: [],
    ...overrides,
  });
  return event;
}

beforeEach(() => vi.resetAllMocks());

describe("ordinary browser fullscreen session", () => {
  it("installs the gate synchronously at the start of app ready", () => {
    const indexSource = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
    expect(indexSource).toMatch(
      /app\.whenReady\(\)\.then\(async \(\) => \{\s*markMainLaunchAppReady\(\);\s*initializeEmbeddedBrowserSession\(\);/,
    );
    const browserSession = {
      protocol: { handle: vi.fn() },
      setPermissionRequestHandler: vi.fn(),
      setPermissionCheckHandler: vi.fn(),
    };
    mocks.fromPartition.mockReturnValue(browserSession);
    initializeEmbeddedBrowserSession();
    expect(mocks.fromPartition.mock.calls).toEqual([[EMBEDDED_BROWSER_PARTITION]]);
    expect(browserSession.setPermissionRequestHandler).toHaveBeenCalledTimes(1);
    expect(browserSession.setPermissionCheckHandler).not.toHaveBeenCalled();
    expect(browserSession.protocol.handle).toHaveBeenCalledWith(
      "zcode-browser-restore",
      expect.any(Function),
    );

    const handler = browserSession.setPermissionRequestHandler.mock.calls[0]![0];
    const callback = vi.fn();
    handler({}, "fullscreen", callback, { isMainFrame: true });
    handler({}, "fullscreen", callback, { isMainFrame: false });
    handler({}, "media", callback, { isMainFrame: false });
    handler({}, "geolocation", callback, { isMainFrame: true });
    mocks.hasSwitch.mockReturnValue(true);
    handler({}, "geolocation", callback, { isMainFrame: true });
    expect(callback.mock.calls).toEqual([[false], [false], [true], [true], [false]]);
  });
});

describe("desktop webview attach and Escape", () => {
  it.each([undefined, "", "persist:other", CODING_PLAN_PARTITION])(
    "rejects ordinary attaches with effective partition %s despite the raw browser partition",
    (partition) => {
      const { willAttach } = createHarness();
      expect(
        willAttach({ partition: EMBEDDED_BROWSER_PARTITION }, { partition }).preventDefault,
      ).toHaveBeenCalledOnce();
    },
  );

  it("rejects an explicit session override that takes precedence over the partition", () => {
    const { willAttach } = createHarness();
    const session = {} as NonNullable<WebPreferences["session"]>;
    expect(
      willAttach(
        { partition: EMBEDDED_BROWSER_PARTITION },
        {
          partition: EMBEDDED_BROWSER_PARTITION,
          session,
        },
      ).preventDefault,
    ).toHaveBeenCalledOnce();
  });

  it("fixes ordinary preload and forwards Escape to the guest even with inner-frame focus", () => {
    const { willAttach, didAttach } = createHarness();
    const params = {
      src: codingPlanUrl,
      partition: EMBEDDED_BROWSER_PARTITION,
      preload: "ignored",
    };
    const prefs = { partition: EMBEDDED_BROWSER_PARTITION, preload: "override" };
    expect(willAttach(params, prefs).preventDefault).not.toHaveBeenCalled();
    expect(prefs.preload).toMatch(/embeddedBrowserJavaScriptDialog\.cjs$/);
    expect(params.preload).toBeUndefined();
    const guest = didAttach();
    expect(pressKey(guest).preventDefault).not.toHaveBeenCalled();
    expect(guest.send.mock.calls).toEqual([[EmbeddedBrowserFullscreenChannels.Escape]]);
    expect(guest.focusedFrame.send).not.toHaveBeenCalled();
    for (const overrides of [
      { type: "keyUp" },
      { key: "Enter" },
      { shift: true },
      { control: true },
      { alt: true },
      { meta: true },
    ]) {
      expect(pressKey(guest, overrides).preventDefault).not.toHaveBeenCalled();
    }
    guest.isDestroyed.mockReturnValue(true);
    pressKey(guest);
    expect(guest.send).toHaveBeenCalledOnce();
  });

  it("preserves Coding Plan preload, partition and key handling", () => {
    const { willAttach, didAttach } = createHarness();
    const params = { src: codingPlanUrl, partition: CODING_PLAN_PARTITION };
    expect(
      willAttach(params, { partition: EMBEDDED_BROWSER_PARTITION }).preventDefault,
    ).toHaveBeenCalledOnce();
    const prefs: WebPreferences = { partition: CODING_PLAN_PARTITION };
    expect(willAttach(params, prefs).preventDefault).not.toHaveBeenCalled();
    expect(prefs.preload).toMatch(/codingPlanWebview\.cjs$/);
    const guest = didAttach();
    expect(pressKey(guest).preventDefault).not.toHaveBeenCalled();
    expect(guest.send).not.toHaveBeenCalled();
    expect(guest.setWindowOpenHandler).toHaveBeenCalledOnce();
  });

  it("leaves plugin attach and its partition to the plugin sandbox host", () => {
    const { willAttach, didAttach } = createHarness();
    const params = { src: "zcode-plugin-sandbox://plugin/shell", partition: "sandbox-1" };
    const prefs = { partition: params.partition };
    mocks.configureGuest.mockReturnValue({ ok: true, sandboxId: "sandbox-1" });
    expect(willAttach(params, prefs).preventDefault).not.toHaveBeenCalled();
    expect(mocks.configureGuest).toHaveBeenCalledWith({
      webPreferences: prefs,
      params,
      ownerWebContentsId: 1,
    });
    const guest = didAttach();
    expect(mocks.attachGuest).toHaveBeenCalledWith(
      expect.objectContaining({ guest, sandboxId: "sandbox-1" }),
    );
    pressKey(guest);
    expect(guest.send).not.toHaveBeenCalled();
  });
});
