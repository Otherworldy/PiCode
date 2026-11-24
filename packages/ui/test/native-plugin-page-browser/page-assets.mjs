/**
 * 页面服务端的静态资源：演示"插件根内"的文档、样式与脚本。
 * 这里刻意保留内联脚本与同源 fetch，用来验证宿主发送的 CSP 真的生效。
 */
export const pageHtml = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <link rel="stylesheet" href="./page.css" />
  </head>
  <body>
    <div id="root">release board</div>
    <script>window.__inlineRan = true;</script>
    <script type="module" src="./page.js"></script>
  </body>
</html>
`;

export const pageCss = "body{margin:0;font:14px system-ui;height:180px}\n";

export const pageScript = `const [, , , instanceId, channel] = location.pathname.split("/");
const send = (message, ports) => {
  const frame = { protocol: "picode-native-plugin-page", version: 1, channel, instanceId, ...message };
  if (ports) parent.postMessage(frame, "*", ports);
  else parent.postMessage(frame, "*");
};
const settings = { count: 0, status: "idle" };
window.__page = {
  channel,
  instanceId,
  send,
  settingsReport: () => ({ count: settings.count, status: settings.status }),
};
// 帧只带 allow-scripts：window.origin 永远是不透明值，location.origin 只是交付 origin。
window.__frameOrigins = { location: location.origin, window: String(window.origin) };
window.__parentDomBlocked = (() => {
  try {
    void parent.document.title;
    return false;
  } catch {
    return true;
  }
})();
window.__parentStorageBlocked = (() => {
  try {
    void parent.localStorage.length;
    return false;
  } catch {
    return true;
  }
})();
window.__hostGlobals = { process: typeof window.process, require: typeof window.require, zcode: typeof window.zcode };
window.__fetchState = "pending";
fetch("./page.css").then(
  () => { window.__fetchState = "allowed"; },
  () => { window.__fetchState = "blocked"; },
);

// 设置事件只经过首个 ready 转移的 MessagePort；页面只回 ACK 并记录状态/计数。
const attachSettingsPort = (port) => {
  port.onmessage = (event) => {
    const frame = event.data;
    if (!frame || frame.type !== "hostSettingsEvent") return;
    settings.count += 1;
    settings.status = "acked";
    port.postMessage({
      channel: frame.channel,
      instanceId: frame.instanceId,
      protocol: frame.protocol,
      sequence: frame.sequence,
      type: "hostSettingsEventAck",
      version: frame.version,
    });
  };
  port.start();
};

if (instanceId !== "pg-e2e-2") {
  const first = new MessageChannel();
  attachSettingsPort(first.port1);
  send({ hostSettingsEvents: true, type: "ready" }, [first.port2]);
  // 重复 ready 携带新端口：宿主应关闭它并继续使用第一个端口。
  setTimeout(() => {
    const duplicate = new MessageChannel();
    send({ hostSettingsEvents: true, type: "ready" }, [duplicate.port2]);
    window.__page.duplicateReadySent = true;
  }, 50);
} else {
  // 旧页面：不带新字段，既有 ready/resize/close 语义不变。
  send({ type: "ready" });
}
new ResizeObserver(() => send({ type: "resize", height: document.body.scrollHeight })).observe(
  document.body,
);
`;
