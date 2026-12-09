// Test entry only. Use the actual window's existing utility process and the production pairing
// controller; only the network listener is loopback. Never install a Windows firewall rule.
const { app, BrowserWindow, MessageChannelMain, utilityProcess } = require("electron");
const { join, normalize } = require("node:path");
const { pathToFileURL } = require("node:url");
const { createMobileRemotePairingController } = require("../../src/main/mobileRemotePairing.ts");
const { requestNativePluginPageResource,requestNativePluginPageDelivery } = require("../../src/main/nativePluginPageProtocol.ts");
const { desktop, webRoot } = JSON.parse(
  require("node:fs").readFileSync(join(__dirname, "fixture-paths.json"), "utf8"),
);
app.setAppPath(desktop);
let host;
const fork = utilityProcess.fork.bind(utilityProcess);
utilityProcess.fork = (path, ...args) => {
  const child = fork(path, ...args);
  if (normalize(path) === normalize(join(desktop, "out/host/index.js"))) host = child;
  return child;
};
const controller = createMobileRemotePairingController({
  selectAddress: () => "127.0.0.2",
  listenHost: "127.0.0.2",
  resolveWebRoot: () => webRoot,
  logger: { info() {}, warn: console.warn },
  getHost: () => host,
  readNativePluginPage: (host, request) => requestNativePluginPageResource(new MessageChannelMain(),host,request),
  readNativePluginPreview: (host, request) => requestNativePluginPageDelivery(new MessageChannelMain(),host,request),
  attachRemote() {
    throw new Error("No SSH fixture");
  },
  resolveWindow(id) {
    const win = BrowserWindow.fromId(id);
    return (
      win && { id, webContentsId: win.webContents.id, onClosed: (fn) => win.once("closed", fn) }
    );
  },
  createChannel() {
    const { port1, port2 } = new MessageChannelMain();
    return {
      port2,
      port1: {
        start: () => port1.start(),
        close: () => port1.close(),
        postMessage: (v) => port1.postMessage(v),
        addEventListener: (_type, fn) => port1.on("message", fn),
        removeEventListener: (_type, fn) => port1.off("message", fn),
      },
    };
  },
});
globalThis.openPairedFixture = async (port) => {
  if (!host) throw new Error("Fixture window has no local Host");
  const result = await controller.start(BrowserWindow.getAllWindows()[0].id, port);
  if (result.status !== "ready") throw new Error(result.reason);
  const win = new BrowserWindow({
    width: 415,
    height: 850,
    webPreferences: {
      partition: "context-fixture-phone",
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.loadURL(result.url).catch(() => {});
  return host.pid;
};
app.once("before-quit", () => controller.stopAll());
import(pathToFileURL(join(desktop, "out/main/index.js")).href).catch((e) => {
  console.error(e);
  app.exit(1);
});
