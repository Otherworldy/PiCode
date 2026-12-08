import { app, session } from "electron";
import { EMBEDDED_BROWSER_PARTITION } from "./browserDataManager.js";
import { installBrowserRestoreBootstrapProtocol } from "./browserView/browserRestoreBootstrapProtocol.js";

export function initializeEmbeddedBrowserSession(): void {
  const browserSession = session.fromPartition(EMBEDDED_BROWSER_PARTITION);
  // Electron 41 在进入原生全屏前直接发起权限请求，保留原有的权限检查处理。
  // 请求处理没有默认回退，因此显式保留该版本默认的地理位置禁用开关和其他请求的默认授权。
  browserSession.setPermissionRequestHandler((_guest, permission, callback) => {
    callback(
      permission !== "fullscreen" &&
        !(permission === "geolocation" && app.commandLine.hasSwitch("disable-geolocation")),
    );
  });
  installBrowserRestoreBootstrapProtocol(browserSession.protocol);
}
