import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BrowserCommand } from "@picode/shared";
import { BrowserGuestManager, type BrowserGuestExecutionContext } from "./browserGuestManager.js";
import type { BrowserTabShellRecord } from "./browserTabRecoveryStore.js";

const electron = vi.hoisted(() => ({ fromId: vi.fn() }));
vi.mock("electron", () => ({ webContents: { fromId: electron.fromId } }));
vi.mock("../logger.js", () => ({ logger: { debug: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

function createGuest(id: number, cdpAvailable = true) {
  let destroyed = false;
  let attached = false;
  const debuggerEvents = new EventEmitter();
  const guest = Object.assign(new EventEmitter(), {
    id,
    mainFrame: {},
    getType: () => "webview",
    isDestroyed: () => destroyed,
    getURL: () => "https://dialog.test/",
    getTitle: () => "Dialog page",
    getZoomFactor: () => 1,
    setZoomFactor: vi.fn(),
    executeJavaScript: vi.fn(async () => ({ width: 800, height: 600 })),
    loadURL: vi.fn(async () => undefined),
    stop: vi.fn(),
    isCurrentlyAudible: () => false,
    isBeingCaptured: () => false,
    session: new EventEmitter(),
    navigationHistory: {
      canGoBack: () => false,
      canGoForward: () => false,
      getAllEntries: () => [],
      getActiveIndex: () => -1,
    },
    debugger: Object.assign(debuggerEvents, {
      isAttached: () => attached,
      attach: vi.fn(() => {
        if (!cdpAvailable) throw new Error("CDP unavailable");
        attached = true;
      }),
      detach: vi.fn(() => {
        attached = false;
      }),
      sendCommand: vi.fn(async (_method: string) => ({})),
    }),
    close: vi.fn(() => {
      destroyed = true;
      guest.emit("destroyed");
    }),
  });
  return guest;
}

type Guest = ReturnType<typeof createGuest>;
type DialogReply = { handled: true; value?: boolean };
const managers: BrowserGuestManager[] = [];

function createHarness(
  cdpAvailable = true,
  residencyOptions: NonNullable<ConstructorParameters<typeof BrowserGuestManager>[8]> = {},
) {
  const guests = new Map<number, Guest>();
  const context: BrowserGuestExecutionContext = {
    requestId: "dialog-request",
    browserId: "dialog-browser",
    browserGeneration: 2,
    windowId: 1,
    workspaceKey: "dialog-workspace",
    sessionId: "dialog-session",
    turnId: "dialog-turn",
    clientMode: "desktop-continuous",
  };
  electron.fromId.mockImplementation((id: number) => guests.get(id));
  const addGuest = () => {
    const guest = createGuest(guests.size + 100, cdpAvailable);
    guests.set(guest.id, guest);
    return guest;
  };
  const opened = new Set<string>();
  const manager = new BrowserGuestManager(
    undefined,
    100,
    undefined,
    (tabId, owner) => {
      // 销毁场景只测试当前 guest 的清理，不自动模拟 renderer 的恢复回复。
      if (opened.has(tabId)) return;
      opened.add(tabId);
      expect(manager.attachGuest(tabId, addGuest().id, owner).ok).toBe(true);
    },
    undefined,
    undefined,
    undefined,
    undefined,
    residencyOptions,
  );
  managers.push(manager);
  const execute = (
    command: BrowserCommand,
    overrides: Partial<BrowserGuestExecutionContext> = {},
  ) => manager.execute({ ...context, ...overrides }, command);
  const newTab = async () => {
    const result = await execute({ method: "newTab" });
    expect(result.ok).toBe(true);
    expect(result.tab?.tabId).toMatch(/^iab-tab:/);
    const tabId = result.tab!.tabId;
    const guest = guests.get(manager.listGuestWebContentsIds().at(-1)!)!;
    return { tabId, guest };
  };
  return { manager, context, execute, newTab, addGuest };
}

beforeEach(() => {
  vi.useFakeTimers();
  electron.fromId.mockReset();
});

afterEach(() => {
  for (const manager of managers.splice(0)) manager.disposeAll();
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe("BrowserGuestManager JavaScript dialog isolation", () => {
  it("holds an agent alert until handleDialog and exposes only its wire descriptor", async () => {
    const { manager, execute, newTab } = createHarness();
    const { tabId, guest } = await newTab();
    const payload = { type: "alert", message: "TypeError: failed\n    at page.js:1:2" };
    const reply = vi.fn<(result: DialogReply) => void>();

    expect(manager.handleJavaScriptDialogRequest(guest.id, payload, reply)).toBe(true);
    expect(reply).not.toHaveBeenCalled();
    for (let index = 0; index < 2; index += 1) {
      const result = await execute({ method: "getDialog", tabId });
      expect(result.ok).toBe(true);
      expect(result.dialog).toEqual(payload);
      expect(JSON.parse(JSON.stringify(result)).dialog).toEqual(payload);
      expect(reply).not.toHaveBeenCalled();
    }
    expect((await execute({ method: "handleDialog", tabId, accept: true })).ok).toBe(true);
    expect(reply).toHaveBeenCalledExactlyOnceWith({ handled: true });
    expect((await execute({ method: "getDialog", tabId })).dialog).toBeNull();
    manager.disposeAll();
    expect(reply).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])("replies to confirm with accept=%s", async (accept) => {
    const { manager, execute, newTab } = createHarness();
    const { tabId, guest } = await newTab();
    const reply = vi.fn<(result: DialogReply) => void>();
    expect(
      manager.handleJavaScriptDialogRequest(
        guest.id,
        { type: "confirm", message: "Continue?" },
        reply,
      ),
    ).toBe(true);
    expect(reply).not.toHaveBeenCalled();
    expect((await execute({ method: "getDialog", tabId })).dialog).toEqual({
      type: "confirm",
      message: "Continue?",
    });
    expect(reply).not.toHaveBeenCalled();
    expect((await execute({ method: "handleDialog", tabId, accept })).ok).toBe(true);
    expect(reply).toHaveBeenCalledExactlyOnceWith({ handled: true, value: accept });
    expect((await execute({ method: "getDialog", tabId })).dialog).toBeNull();
  });

  it("receives and handles dialogs even when CDP cannot attach", async () => {
    const { manager, execute, newTab } = createHarness(false);
    const { tabId, guest } = await newTab();
    expect(guest.debugger.isAttached()).toBe(false);
    const reply = vi.fn<(result: DialogReply) => void>();
    expect(
      manager.handleJavaScriptDialogRequest(
        guest.id,
        { type: "confirm", message: "Detached" },
        reply,
      ),
    ).toBe(true);
    expect((await execute({ method: "getDialog", tabId })).dialog?.message).toBe("Detached");
    expect((await execute({ method: "handleDialog", tabId, accept: true })).ok).toBe(true);
    expect(reply).toHaveBeenCalledExactlyOnceWith({ handled: true, value: true });
    expect(guest.debugger.isAttached()).toBe(false);
    expect(
      guest.debugger.sendCommand.mock.calls.some(
        ([method]) => method === "Page.handleJavaScriptDialog",
      ),
    ).toBe(false);
  });

  it.each([
    ["rebind", "alert", true],
    ["rebind", "confirm", true],
    ["rebind", "confirm", false],
    ["suspended", "alert", true],
    ["suspended", "confirm", true],
    ["suspended", "confirm", false],
  ] as const)("replies during %s recovery to %s with accept=%s", async (mode, type, accept) => {
    vi.useRealTimers();
    const shells: BrowserTabShellRecord[] = [];
    let guest: Guest;
    const { manager, context, execute, newTab, addGuest } = createHarness(true, {
      recoveryStore: {
        listShells: async () => shells,
        getPageState: async () => null,
        upsert: async () => undefined,
        upsertPageState: async () => undefined,
        removePageState: async () => undefined,
        remove: async () => undefined,
      },
      onRestoreTabRequested: (payload) => {
        queueMicrotask(() => {
          expect(
            manager.attachGuest(payload.tabId, guest.id, {
              ...context,
              residencyGeneration: payload.generation,
            }).ok,
          ).toBe(true);
        });
      },
    });
    let tabId = "iab-tab:restored-dialog";
    if (mode === "rebind") {
      const original = await newTab();
      tabId = original.tabId;
      original.guest.close();
    } else {
      shells.push({
        schemaVersion: 1,
        tabId,
        windowBindingId: null,
        workspaceKey: context.workspaceKey,
        sessionId: context.sessionId,
        browserId: context.browserId,
        browserGeneration: context.browserGeneration,
        origin: "agent",
        lifecycle: "active",
        restoreUrl: "https://dialog.test/",
        title: "Dialog page",
        faviconUrl: null,
        viewport: null,
        openedAt: 1,
        lastSelectedAt: null,
        updatedAt: 1,
      });
      expect(await manager.restoreTabs(context)).toHaveLength(1);
    }
    guest = addGuest();
    const navigationStarted = Promise.withResolvers<void>();
    let navigationCompleted = false;
    let recoveryCompleted = false;
    const payload = { type, message: "Recovery first-screen" };
    const reply = vi.fn<(result: DialogReply) => void>();
    guest.loadURL.mockImplementationOnce(async () => {
      const released = Promise.withResolvers<void>();
      expect(
        manager.handleJavaScriptDialogRequest(guest.id, payload, (result) => {
          expect(recoveryCompleted).toBe(false);
          reply(result);
          released.resolve();
        }),
      ).toBe(true);
      navigationStarted.resolve();
      await released.promise;
      navigationCompleted = true;
    });
    if (mode === "rebind") expect(manager.attachGuest(tabId, guest.id, context).ok).toBe(true);
    const recovery = manager.ensureResidentFromRenderer({ ...context, tabId }).then(
      () => {
        recoveryCompleted = true;
        return null;
      },
      (error: unknown) => error,
    );
    await navigationStarted.promise;
    expect((await execute({ method: "getDialog", tabId })).dialog).toEqual(payload);
    expect(navigationCompleted).toBe(false);
    expect(recoveryCompleted).toBe(false);
    expect(reply).not.toHaveBeenCalled();
    expect(
      (await execute({ method: "handleDialog", tabId, accept }, { sessionId: "other-session" })).ok,
    ).toBe(false);
    expect(
      (
        await manager.execute(
          { ...context, requestId: "handle-recovery-dialog" },
          { method: "handleDialog", tabId, accept },
          AbortSignal.timeout(250),
        )
      ).ok,
    ).toBe(true);
    expect(reply).toHaveBeenCalledExactlyOnceWith({
      handled: true,
      ...(type === "confirm" ? { value: accept } : {}),
    });
    expect(await recovery).toBeNull();
    expect(navigationCompleted).toBe(true);
    expect((await execute({ method: "getDialog", tabId })).dialog).toBeNull();
    expect(
      guest.debugger.sendCommand.mock.calls.some(
        ([method]) => method === "Page.handleJavaScriptDialog",
      ),
    ).toBe(false);
  });

  it("rejects a pending reply after the guest starts detaching", async () => {
    const { manager, execute, newTab } = createHarness();
    const { tabId, guest } = await newTab();
    const reply = vi.fn();
    manager.handleJavaScriptDialogRequest(guest.id, { type: "confirm", message: "Crash" }, reply);
    guest.emit("render-process-gone", {}, { reason: "crashed" });
    const result = await execute({ method: "handleDialog", tabId, accept: true });
    expect(result.ok).toBe(false);
    expect(reply).not.toHaveBeenCalled();
    guest.close();
    expect(reply).toHaveBeenCalledExactlyOnceWith({ handled: true, value: false });
  });

  it("isolates a manual tab only while claimed, cancelling its pending dialog on release", async () => {
    const { manager, context, execute, addGuest } = createHarness();
    const guest = addGuest();
    const tabId = "manual-tab";
    expect(manager.attachGuest(tabId, guest.id, context).ok).toBe(true);
    const payload = { type: "confirm", message: "Manual" };
    const manualReply = vi.fn();
    expect(manager.handleJavaScriptDialogRequest(guest.id, payload, manualReply)).toBe(false);
    expect(manualReply).not.toHaveBeenCalled();

    expect((await execute({ method: "claimTab", tabId })).ok).toBe(true);
    const claimedReply = vi.fn();
    expect(manager.handleJavaScriptDialogRequest(guest.id, payload, claimedReply)).toBe(true);
    expect((await execute({ method: "getDialog", tabId })).dialog).toEqual(payload);
    expect(claimedReply).not.toHaveBeenCalled();
    manager.endTurn(context, context.turnId);
    manager.endTurn(context, context.turnId);
    expect(claimedReply).toHaveBeenCalledExactlyOnceWith({ handled: true, value: false });
    const releasedReply = vi.fn();
    expect(manager.handleJavaScriptDialogRequest(guest.id, payload, releasedReply)).toBe(false);
    expect(releasedReply).not.toHaveBeenCalled();
    expect(manualReply).not.toHaveBeenCalled();
  });

  it.each([
    { sessionId: "other-session" },
    { workspaceKey: "other-workspace" },
    { windowId: 2 },
    { browserId: "other-browser" },
    { browserGeneration: 1 },
    { remoteSessionId: "other-remote" },
  ])("rejects dialog access from another scope: %j", async (overrides) => {
    const { manager, execute, newTab } = createHarness();
    const { tabId, guest } = await newTab();
    const payload = { type: "confirm", message: "Owner only" };
    const reply = vi.fn();
    expect(manager.handleJavaScriptDialogRequest(guest.id, payload, reply)).toBe(true);
    expect((await execute({ method: "getDialog", tabId }, overrides)).ok).toBe(false);
    expect((await execute({ method: "handleDialog", tabId, accept: true }, overrides)).ok).toBe(
      false,
    );
    expect(reply).not.toHaveBeenCalled();
    expect((await execute({ method: "getDialog", tabId })).dialog).toEqual(payload);
    expect((await execute({ method: "handleDialog", tabId, accept: true })).ok).toBe(true);
    expect(reply).toHaveBeenCalledExactlyOnceWith({ handled: true, value: true });
  });

  it.each(["closeSession", "endTurn", "destroyed", "close"] as const)(
    "cancels a pending confirm exactly once on %s",
    async (cleanup) => {
      const { manager, context, execute, newTab } = createHarness();
      const { tabId, guest } = await newTab();
      const reply = vi.fn();
      expect(
        manager.handleJavaScriptDialogRequest(
          guest.id,
          { type: "confirm", message: "Pending" },
          reply,
        ),
      ).toBe(true);
      if (cleanup === "closeSession") {
        manager.closeSession(context);
        manager.closeSession(context);
      } else if (cleanup === "endTurn") {
        manager.endTurn(context, context.turnId);
        manager.endTurn(context, context.turnId);
        expect((await execute({ method: "getDialog", tabId })).dialog).toBeNull();
      } else if (cleanup === "destroyed") {
        guest.close();
        guest.emit("destroyed");
      } else {
        expect((await execute({ method: "close", tabId })).ok).toBe(true);
        expect(
          manager.handleJavaScriptDialogRequest(
            guest.id,
            { type: "alert", message: "Late" },
            vi.fn(),
          ),
        ).toBe(false);
      }
      expect(reply).toHaveBeenCalledExactlyOnceWith({ handled: true, value: false });
      manager.disposeAll();
      expect(reply).toHaveBeenCalledTimes(1);
    },
  );

  it("cancels the replaced guest once and keeps its late destruction from clearing the new dialog", async () => {
    const { manager, context, execute, newTab, addGuest } = createHarness();
    const { tabId, guest: oldGuest } = await newTab();
    const oldReply = vi.fn();
    const payload = { type: "confirm", message: "Old guest" };
    expect(manager.handleJavaScriptDialogRequest(oldGuest.id, payload, oldReply)).toBe(true);
    const replacement = addGuest();
    expect(manager.attachGuest(tabId, replacement.id, context).ok).toBe(true);
    expect(oldReply).toHaveBeenCalledExactlyOnceWith({ handled: true, value: false });
    const staleReply = vi.fn();
    expect(manager.handleJavaScriptDialogRequest(oldGuest.id, payload, staleReply)).toBe(false);
    expect(staleReply).not.toHaveBeenCalled();
    const newReply = vi.fn();
    const newPayload = { type: "confirm", message: "New guest" };
    expect(manager.handleJavaScriptDialogRequest(replacement.id, newPayload, newReply)).toBe(true);
    oldGuest.close();
    expect((await execute({ method: "getDialog", tabId })).dialog).toEqual(newPayload);
    expect(newReply).not.toHaveBeenCalled();
    expect((await execute({ method: "handleDialog", tabId, accept: true })).ok).toBe(true);
    expect(newReply).toHaveBeenCalledExactlyOnceWith({ handled: true, value: true });
    expect(oldReply).toHaveBeenCalledTimes(1);
  });

  it("cancels a second frame request without overwriting the first pending dialog", async () => {
    const { manager, execute, newTab } = createHarness();
    const { tabId, guest } = await newTab();
    const first = { type: "confirm", message: "First frame" };
    const firstReply = vi.fn();
    const secondReply = vi.fn();
    expect(manager.handleJavaScriptDialogRequest(guest.id, first, firstReply)).toBe(true);
    expect(
      manager.handleJavaScriptDialogRequest(
        guest.id,
        { type: "confirm", message: "Second frame" },
        secondReply,
      ),
    ).toBe(true);
    expect(secondReply).toHaveBeenCalledExactlyOnceWith({ handled: true, value: false });
    expect(firstReply).not.toHaveBeenCalled();
    expect((await execute({ method: "getDialog", tabId })).dialog).toEqual(first);
    expect((await execute({ method: "handleDialog", tabId, accept: true })).ok).toBe(true);
    expect(firstReply).toHaveBeenCalledExactlyOnceWith({ handled: true, value: true });
    manager.disposeAll();
    expect(secondReply).toHaveBeenCalledTimes(1);
  });
});
