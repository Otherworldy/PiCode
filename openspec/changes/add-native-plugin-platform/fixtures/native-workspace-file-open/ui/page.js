const [, , , encodedInstanceId, channel] = location.pathname.split("/");
const envelope = {
  protocol: "picode-native-plugin-page", version: 1, channel,
  instanceId: decodeURIComponent(encodedInstanceId ?? ""),
};
const receipt = document.querySelector("#receipt");
let sequence = 0;
let referenceId;
let viaWindow = false;
addEventListener("message", ({ data }) => {
  if (data?.type === "openWorkspaceFileResult" || data?.type === "selectFileResult") viaWindow = true;
});

function request(intent) {
  const isOpen = intent === "openWorkspaceFile";
  const requestId = `fixture-${++sequence}`;
  const ports = new MessageChannel();
  receipt.textContent = "";
  ports.port1.onmessage = ({ data }) => {
    ports.port1.close();
    if (data?.requestId !== requestId || data?.type !== `${intent}Result`) return;
    if (Object.entries(envelope).some(([key, value]) => data[key] !== value)) return;
    const result = data.result;
    if (!isOpen && result?.status === "selected") referenceId = result.reference.referenceId;
    const keys = Object.keys(result ?? {}).sort().join(",");
    const valid = result?.intent === (isOpen ? "open-workspace-file" : "select-file") &&
      (result?.status === "completed" ? keys === "intent,status" :
        result?.status === "selected" ? keys === "intent,reference,status" : keys === "intent,reason,status");
    receipt.textContent = JSON.stringify({ status: result?.status, reason: result?.reason, valid, viaWindow });
  };
  parent.postMessage({
    ...envelope, type: `${intent}Request`, requestId,
    ...(isOpen ? { referenceId: referenceId ?? "unissued-reference-001" } : {}),
  }, "*", [ports.port2]);
}

document.querySelector("#select").addEventListener("click", () => request("selectFile"));
document.querySelector("#open").addEventListener("click", () => request("openWorkspaceFile"));
parent.postMessage({ ...envelope, type: "ready" }, "*");
