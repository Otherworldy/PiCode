import assert from "node:assert/strict";

const PROTOCOL = "picode-native-plugin-page";

/**
 * 页面侧发起一次 copy-text：载荷只有关联号与有界文本，结果只回到本请求转交的端口。
 * 同时记录窗口上是否也收到了结果（必须永远是 `false`）。
 */
const sendCopyTextRequest = (frame, requestId, text) =>
  frame.evaluate(
    ({ requestId, text }) => {
      const { port1, port2 } = new MessageChannel();
      window.__copyText = { result: null, windowResult: false };
      port1.onmessage = (event) => {
        window.__copyText.result = event.data;
        port1.close();
      };
      addEventListener("message", (event) => {
        if (event.data?.type === "copyTextResult")
          window.__copyText.windowResult = true;
      });
      parent.postMessage(
        {
          channel: window.__page.channel,
          instanceId: window.__page.instanceId,
          protocol: "picode-native-plugin-page",
          requestId,
          text,
          type: "copyTextRequest",
          version: 1,
        },
        "*",
        [port2],
      );
    },
    { requestId, text },
  );

/** 活体授权复核未通过：不渲染确认条、不写剪贴板，立刻结算 `rejected` / `intent-unsupported`。 */
export async function assertCopyTextDeniedBeforeConfirmation({
  frame,
  page,
  token,
}) {
  await page.evaluate(() => {
    window.nativePluginPageScenario.copyTextGranted = false;
  });
  await sendCopyTextRequest(frame, "copy-denied", "secret text");
  await frame.waitForFunction(() => window.__copyText?.result !== null);
  assert.deepEqual(
    await frame.evaluate(() => ({
      result: window.__copyText.result,
      viaWindow: window.__copyText.windowResult,
    })),
    {
      result: {
        channel: token,
        instanceId: "pg-e2e-1",
        protocol: PROTOCOL,
        requestId: "copy-denied",
        result: {
          intent: "copy-text",
          reason: "intent-unsupported",
          status: "rejected",
        },
        type: "copyTextResult",
        version: 1,
      },
      viaWindow: false,
    },
  );
  assert.equal(
    await page.locator('[data-testid="native-plugin-page-copy-text"]').count(),
    0,
    "an unauthorized request must not render the host confirmation bar",
  );
  assert.deepEqual(
    await page.evaluate(() => window.nativePluginPageScenario.copyTextWrites),
    [],
  );
}

/**
 * 受信点击只写一次：脚本派发的点击不写、不结算，真实点击后结果只经专用端口回到请求文档。
 * 上一步已经把授权复核设为通过，这里重新置真（同一状态机，不需要重挂载页面）。
 */
export async function assertCopyTextTrustedClick({ frame, page, token }) {
  await page.evaluate(() => {
    window.nativePluginPageScenario.copyTextGranted = true;
  });
  const rechecksBefore = await page.evaluate(
    () => window.nativePluginPageScenario.copyTextAuthorizations,
  );
  await sendCopyTextRequest(frame, "copy-allowed", "copied text");
  const prompt = page.locator('[data-testid="native-plugin-page-copy-text"]');
  await prompt.waitFor({ state: "visible" });
  assert.equal(
    await page.evaluate(
      () => window.nativePluginPageScenario.copyTextAuthorizations,
    ),
    rechecksBefore + 1,
    "the confirmation bar appears only after one live recheck",
  );
  assert.equal(
    await page
      .locator('[data-testid="native-plugin-page-copy-text-preview"]')
      .innerText(),
    "copied text",
    "the host bar shows what will be copied",
  );
  // 脚本派发的点击不是用户手势：不写、不结算，确认条留给真实用户。
  await page.evaluate(() => {
    document
      .querySelector('[data-testid="native-plugin-page-copy-text-confirm"]')
      ?.click();
  });
  assert.deepEqual(
    await page.evaluate(() => window.nativePluginPageScenario.copyTextWrites),
    [],
    "an untrusted click must not reach the clipboard",
  );
  assert.equal(await frame.evaluate(() => window.__copyText?.result), null);
  await page
    .locator('[data-testid="native-plugin-page-copy-text-confirm"]')
    .click();
  await frame.waitForFunction(() => window.__copyText?.result !== null);
  assert.deepEqual(
    await page.evaluate(() => window.nativePluginPageScenario.copyTextWrites),
    ["copied text"],
  );
  assert.equal(
    await page.evaluate(
      () => window.nativePluginPageScenario.copyTextAuthorizations,
    ),
    rechecksBefore + 2,
    "the click rechecks authorization again before supplying the bytes",
  );
  assert.deepEqual(
    await frame.evaluate(() => ({
      result: window.__copyText.result,
      viaWindow: window.__copyText.windowResult,
    })),
    {
      result: {
        channel: token,
        instanceId: "pg-e2e-1",
        protocol: PROTOCOL,
        requestId: "copy-allowed",
        result: { intent: "copy-text", status: "completed" },
        type: "copyTextResult",
        version: 1,
      },
      viaWindow: false,
    },
  );
  await prompt.waitFor({ state: "detached" });
}

/**
 * 确认条显示之后撤权：真实点击仍会在同一任务里开始写入，但表示 promise 被拒，
 * 剪贴板没有任何表示，结果结算 `rejected` / `intent-unsupported`。
 */
export async function assertCopyTextRevokedAfterConfirmation({
  frame,
  page,
  token,
}) {
  await page.evaluate(() => {
    window.nativePluginPageScenario.copyTextGranted = true;
    window.nativePluginPageScenario.copyTextWrites.length = 0;
  });
  await sendCopyTextRequest(frame, "copy-revoked", "revoked text");
  const prompt = page.locator('[data-testid="native-plugin-page-copy-text"]');
  await prompt.waitFor({ state: "visible" });
  const rechecksBefore = await page.evaluate(
    () => window.nativePluginPageScenario.copyTextAuthorizations,
  );
  // 确认条已经显示，用户点击之前宿主侧撤权。
  await page.evaluate(() => {
    window.nativePluginPageScenario.copyTextGranted = false;
  });
  await page
    .locator('[data-testid="native-plugin-page-copy-text-confirm"]')
    .click();
  await frame.waitForFunction(() => window.__copyText?.result !== null);
  assert.deepEqual(
    await frame.evaluate(() => ({
      result: window.__copyText.result,
      viaWindow: window.__copyText.windowResult,
    })),
    {
      result: {
        channel: token,
        instanceId: "pg-e2e-1",
        protocol: PROTOCOL,
        requestId: "copy-revoked",
        result: {
          intent: "copy-text",
          reason: "intent-unsupported",
          status: "rejected",
        },
        type: "copyTextResult",
        version: 1,
      },
      viaWindow: false,
    },
  );
  assert.deepEqual(
    await page.evaluate(() => window.nativePluginPageScenario.copyTextWrites),
    [],
    "revocation after the confirmation bar must not write any representation",
  );
  assert.equal(
    await page.evaluate(
      () => window.nativePluginPageScenario.copyTextAuthorizations,
    ),
    rechecksBefore + 1,
    "the click rechecks authorization before supplying the bytes",
  );
  await prompt.waitFor({ state: "detached" });
}

/**
 * 真实引擎探测（不是替身）：确认 Electron 渲染进程支持带延迟表示的 `ClipboardItem`，
 * 并在窗口可见、聚焦时尝试一次真实 `navigator.clipboard.write`，再从主进程读回系统剪贴板。
 */
export async function assertDeferredClipboardSupport({ electronApp, page }) {
  await electronApp.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    window.show();
    window.focus();
  });
  await page.bringToFront();
  const facts = await page.evaluate(async () => {
    const Item =
      typeof globalThis.ClipboardItem === "function"
        ? globalThis.ClipboardItem
        : undefined;
    const write = navigator.clipboard?.write;
    const surface = {
      clipboardItem: typeof Item,
      clipboardWrite: typeof write,
      secureContext: window.isSecureContext,
    };
    if (!Item || typeof write !== "function")
      return { ...surface, supported: false };
    // 表示 promise 在构造之后才结算：真实引擎必须接受这种延迟表示。
    const deferred = (text) =>
      new Promise((resolve) =>
        setTimeout(() => resolve(new Blob([text], { type: "text/plain" })), 25),
      );
    const item = new Item({ "text/plain": deferred("deferred-ok") });
    const resolved = await (await item.getType("text/plain")).text();
    try {
      await write.call(navigator.clipboard, [
        new Item({ "text/plain": deferred("deferred-write") }),
      ]);
      return { ...surface, resolved, supported: true, wrote: true };
    } catch (error) {
      return {
        ...surface,
        error: String(error),
        resolved,
        supported: true,
        wrote: false,
      };
    }
  });
  assert.equal(
    facts.secureContext,
    true,
    "the loopback host origin is a secure context",
  );
  assert.equal(
    facts.clipboardItem,
    "function",
    "ClipboardItem is available in the renderer",
  );
  assert.equal(
    facts.clipboardWrite,
    "function",
    "clipboard.write is available in the renderer",
  );
  assert.equal(facts.supported, true);
  assert.equal(
    facts.resolved,
    "deferred-ok",
    "a deferred representation resolves in the real engine",
  );
  if (facts.wrote) {
    // 真实系统剪贴板已经收到延迟表示的字节。
    const system = await electronApp.evaluate(({ clipboard }) =>
      clipboard.readText(),
    );
    assert.equal(
      system,
      "deferred-write",
      "the OS clipboard holds the deferred representation",
    );
  }
  return facts;
}

/**
 * 没有执行器的实例（未宣告，或控制端不在安全上下文、拿不到 `navigator.clipboard`）：
 * 请求直接结算 `unavailable` / `clipboard-unavailable`，不渲染确认条。
 */
export async function assertCopyTextWithoutExecutor({ frame, page }) {
  await sendCopyTextRequest(frame, "copy-unavailable", "x");
  await frame.waitForFunction(() => window.__copyText?.result !== null);
  assert.deepEqual(
    await frame.evaluate(() => ({
      requestId: window.__copyText.result?.requestId,
      result: window.__copyText.result?.result,
      viaWindow: window.__copyText.windowResult,
    })),
    {
      requestId: "copy-unavailable",
      result: {
        intent: "copy-text",
        reason: "clipboard-unavailable",
        status: "unavailable",
      },
      viaWindow: false,
    },
  );
  assert.equal(
    await page.locator('[data-testid="native-plugin-page-copy-text"]').count(),
    0,
  );
}
