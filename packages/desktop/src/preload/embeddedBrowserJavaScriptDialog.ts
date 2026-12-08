import { contextBridge, ipcRenderer } from "electron";
import { PlatformChannels } from "@picode/shared";
import { installEmbeddedBrowserFullscreen } from "./embeddedBrowserFullscreen.js";
import { installEmbeddedBrowserWheelForwarding } from "./embeddedBrowserWheel.js";

const BRIDGE_KEY = "__zcodeEmbeddedBrowserJavaScriptDialog__";

if (typeof window !== "undefined") {
  installEmbeddedBrowserWheelForwarding(window, (channel, payload) => {
    ipcRenderer.sendToHost(channel, payload);
  });
}

interface DialogBridgeResult {
  handled: boolean;
  value?: boolean;
}

contextBridge.exposeInMainWorld(BRIDGE_KEY, {
  show(type: "alert" | "confirm", message: string): DialogBridgeResult {
    try {
      const result = ipcRenderer.sendSync(PlatformChannels.EmbeddedBrowserJavaScriptDialog, {
        type,
        message,
      }) as unknown;
      if (typeof result !== "object" || result === null) return { handled: false };
      const candidate = result as Partial<DialogBridgeResult>;
      if (candidate.handled !== true) return { handled: false };
      return {
        handled: true,
        ...(typeof candidate.value === "boolean" ? { value: candidate.value } : {}),
      };
    } catch {
      // Main 不可用时返回未处理；普通 browser guest 的 disableDialogs 边界
      // 保证原生 API 回退也不会把工具网页错误弹成 PiCode 系统框。
      return { handled: false };
    }
  },
});

contextBridge.executeInMainWorld({
  func: (bridgeKey: string) => {
    type Bridge = {
      show: (type: "alert" | "confirm", message: string) => DialogBridgeResult;
    };
    const bridge = (window as unknown as Record<string, Bridge | undefined>)[bridgeKey];
    if (!bridge) return;

    const installedConfirmByWindow = new WeakMap<Window, Window["confirm"]>();
    const observedFrames = new WeakSet<HTMLIFrameElement>();

    // 跨 world 序列化时，对象方法不会引用压缩器的 keepNames 辅助函数。
    const frames = {
      installInWindow(target: Window): void {
        try {
          if (installedConfirmByWindow.get(target) === target.confirm) return;
          const nativeAlert = target.alert.bind(target);
          const nativeConfirm = target.confirm.bind(target);
          target.alert = (message?: unknown): void => {
            const text = message === undefined ? "" : String(message);
            const result = bridge.show("alert", text);
            if (!result.handled) nativeAlert(text);
          };
          const { confirm: wrappedConfirm } = {
            confirm(message?: string): boolean {
              const text = message === undefined ? "" : String(message);
              const result = bridge.show("confirm", text);
              return result.handled ? result.value === true : nativeConfirm(text);
            },
          };
          target.confirm = wrappedConfirm;
          installedConfirmByWindow.set(target, wrappedConfirm);
        } catch {
          // 跨源 frame 不允许宿主读取 Window；它在真实导航时会自行加载同一 preload。
        }
      },

      installFrameTree(target: Window): void {
        frames.installInWindow(target);
        try {
          for (const frame of target.document.querySelectorAll("iframe")) {
            if (!observedFrames.has(frame)) {
              observedFrames.add(frame);
              frame.addEventListener(
                "load",
                () => {
                  if (frame.contentWindow) frames.installFrameTree(frame.contentWindow);
                },
                true,
              );
            }
            if (frame.contentWindow) frames.installFrameTree(frame.contentWindow);
          }
        } catch {
          // 跨源文档的 frame tree 由对应 frame 自己的 preload 处理。
        }
      },

      observeFrames(): void {
        frames.installFrameTree(window);
        const root = window.document?.documentElement;
        if (!root) return;
        // 无 src 的继承型 about:blank iframe 不发生文档级导航，Electron 不会
        // 为它单独执行 preload；监听页面插入后，从同源父 frame 安装相同包装。
        new window.MutationObserver(() => frames.installFrameTree(window)).observe(root, {
          childList: true,
          subtree: true,
        });
      },
    };
    frames.installFrameTree(window);
    if (window.document?.documentElement) frames.observeFrames();
    else window.addEventListener?.("DOMContentLoaded", frames.observeFrames, { once: true });
  },
  args: [BRIDGE_KEY],
});

if (typeof window !== "undefined") installEmbeddedBrowserFullscreen();
