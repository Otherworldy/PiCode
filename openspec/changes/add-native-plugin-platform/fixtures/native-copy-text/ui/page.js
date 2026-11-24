const [, , , encodedInstanceId, channel] = location.pathname.split("/");
const instanceId = decodeURIComponent(encodedInstanceId ?? "");
const envelope = { protocol: "picode-native-plugin-page", version: 1, channel, instanceId };
const receipt = document.querySelector("#receipt");
let sequence = 0;
let pending;

// 结果只应回到本请求转交的专用端口；窗口上出现结果帧说明隔离边界被绕过。
let windowResult = false;
addEventListener("message", (event) => {
  if (event.data?.type === "copyTextResult") windowResult = true;
});

function receiveResult(frame) {
  if (frame?.type !== "copyTextResult" || !pending) return;
  if (Object.entries(envelope).some(([key, value]) => frame[key] !== value)) return;
  if (frame.requestId !== pending.requestId) return;
  const result = frame.result;
  const shape = result?.status === "completed" ? "intent,status" : "intent,reason,status";
  const valid =
    result?.intent === "copy-text" && Object.keys(result ?? {}).sort().join(",") === shape;
  receipt.textContent = JSON.stringify({
    requestId: pending.requestId,
    sent: pending.text,
    status: result?.status,
    reason: result?.reason,
    viaWindow: windowResult,
    valid,
  });
  pending = undefined;
}

document.querySelector("#request").addEventListener("click", () => {
  if (pending) return;
  const text = `picode native copy-text probe #${++sequence}`;
  const requestId = `copy-${sequence}`;
  pending = { requestId, text };
  receipt.textContent = "";
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = ({ data }) => {
    port1.close();
    receiveResult(data);
  };
  parent.postMessage({ ...envelope, type: "copyTextRequest", requestId, text }, "*", [port2]);
});
parent.postMessage({ ...envelope, type: "ready" }, "*");
