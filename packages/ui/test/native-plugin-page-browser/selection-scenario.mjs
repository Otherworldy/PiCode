import assert from "node:assert/strict";

export async function assertDocumentBoundSelectionReceipt(firstFrame) {
  await firstFrame.evaluate(() => {
    const { port1, port2 } = new MessageChannel();
    window.__selectionResult = null;
    window.__selectionWindowResult = false;
    addEventListener("message", (event) => {
      if (event.data?.type === "selectFileResult") window.__selectionWindowResult = true;
    });
    port1.onmessage = (event) => {
      window.__selectionResult = event.data;
      port1.close();
    };
    parent.postMessage(
      {
        protocol: "picode-native-plugin-page",
        version: 1,
        channel: window.__page.channel,
        instanceId: window.__page.instanceId,
        type: "selectFileRequest",
        requestId: "no-executor",
      },
      "*",
      [port2],
    );
  });
  await firstFrame.waitForFunction(
    () => window.__selectionResult || window.__selectionWindowResult,
  );
  assert.deepEqual(
    await firstFrame.evaluate(() => ({
      viaWindow: window.__selectionWindowResult,
      requestId: window.__selectionResult?.requestId,
      status: window.__selectionResult?.result.status,
    })),
    { viaWindow: false, requestId: "no-executor", status: "unavailable" },
  );
}
