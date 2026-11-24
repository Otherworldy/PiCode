const [, , , encodedInstanceId, channel] = location.pathname.split("/");
const instanceId = decodeURIComponent(encodedInstanceId ?? "");
const envelope = { protocol: "picode-native-plugin-page", version: 1, channel, instanceId };
let nextRequest = 0;
let pending;
const receipt = document.querySelector("#receipt");

function receiveResult(frame) {
  if (frame?.type !== "selectFileResult" || !pending) return;
  if (Object.entries(envelope).some(([key, value]) => frame[key] !== value) || frame.requestId !== pending) return;
  const result = frame.result;
  const reference = result?.reference;
  const valid = result?.intent === "select-file" && (result.status !== "selected" || (
    Object.keys(result).sort().join(",") === "intent,reference,status" &&
    Object.keys(reference ?? {}).sort().join(",") === "displayName,referenceId,source"
  ));
  receipt.textContent = JSON.stringify({
    status: result?.status,
    source: reference?.source,
    stage: result?.stage,
    valid,
  });
  pending = undefined;
}

document.querySelector("#request").addEventListener("click", () => {
  if (pending) return;
  pending = `selection-${++nextRequest}`;
  receipt.textContent = "";
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = ({ data }) => {
    port1.close();
    receiveResult(data);
  };
  parent.postMessage({ ...envelope, type: "selectFileRequest", requestId: pending }, "*", [port2]);
});
parent.postMessage({ ...envelope, type: "ready" }, "*");
