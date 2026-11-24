// Isolated app.page document. The bridge only carries ready/resize/close plus
// the optional hostSettingsEvent lease negotiated by the first ready frame.
const [, , , encodedInstanceId, channel] = location.pathname.split("/");
const instanceId = decodeURIComponent(encodedInstanceId ?? "");
const statusNode = document.querySelector("#status");
const settingsNode = document.querySelector("#settings");

const send = (message, ports) => {
  const frame = {
    protocol: "picode-native-plugin-page",
    version: 1,
    channel,
    instanceId,
    ...message,
  };
  if (ports) parent.postMessage(frame, "*", ports);
  else parent.postMessage(frame, "*");
};

let receivedSettings = 0;
const port = new MessageChannel();
port.port1.onmessage = (event) => {
  const frame = event.data;
  if (!frame || frame.type !== "hostSettingsEvent") return;
  receivedSettings += 1;
  const revision = frame.payload?.revision;
  const changed = Array.isArray(frame.payload?.changed) ? frame.payload.changed.length : 0;
  settingsNode.textContent = `设置事件：${receivedSettings}，变更键：${changed}，修订号：${typeof revision === "number" ? revision : "未知"}，ACK 已发送`;
  port.port1.postMessage({
    protocol: frame.protocol,
    version: 1,
    channel,
    instanceId,
    type: "hostSettingsEventAck",
    sequence: frame.sequence,
  });
};
port.port1.start();

statusNode.textContent = "来自无 MCP ZIP 的独立页模块";
document.querySelector("#close").addEventListener("click", () => send({ type: "close" }));

new ResizeObserver(() => {
  send({ type: "resize", height: document.body.scrollHeight });
}).observe(document.body);

send({ type: "ready", hostSettingsEvents: true }, [port.port2]);
