import { contextBridge, ipcRenderer } from "electron";
import {
  EmbeddedBrowserFullscreenChannels as Channels,
  isEmbeddedBrowserFullscreenCommand,
} from "@picode/shared";

export function installEmbeddedBrowserFullscreen(): void {
  if (window !== window.top) return;

  const documentId = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  let generation: number | undefined;
  const report = (active: boolean): void => {
    if (generation !== undefined && typeof active === "boolean") {
      ipcRenderer.sendToHost(Channels.State, { generation, documentId, active });
    }
  };
  // 同步安装，确保首屏脚本读取的是页内能力。跨 world 只传状态布尔值和呈现控制函数。
  const control: unknown = contextBridge.executeInMainWorld({
    func: installInPage,
    args: [report],
  });
  if (typeof control !== "function") return;

  ipcRenderer.on(Channels.Command, (_event, command: unknown) => {
    if (!isEmbeddedBrowserFullscreenCommand(command)) return;
    if (command.kind === "bind") {
      if (generation !== undefined && command.generation <= generation) return;
      generation = command.generation;
      control(command.eligible);
      report(false);
    } else if (command.generation === generation && command.documentId === documentId) {
      control();
    }
  });
  ipcRenderer.on(Channels.Escape, () => control());
}

function installInPage(report: (active: boolean) => void): (eligible?: boolean) => void {
  const nativeEnabled = Object.getOwnPropertyDescriptor(
    Document.prototype,
    "fullscreenEnabled",
  )?.get;
  const showPopover = HTMLElement.prototype.showPopover;
  const hidePopover = HTMLElement.prototype.hidePopover;
  const supported = typeof showPopover === "function" && typeof hidePopover === "function";
  const enqueue = window.setTimeout.bind(window);
  const EventConstructor = Event;
  let eligible = false;
  let away = false;
  let entering = false;
  let current: { element: HTMLElement; restore: () => void } | undefined;
  const observer = new MutationObserver(() => page.onToggle());

  // Electron 序列化安装函数。用对象方法避免 esbuild keepNames 插入外部辅助函数。
  const page = {
    allowed(): boolean {
      return supported && nativeEnabled?.call(document) === true;
    },
    visible(): boolean {
      return document.visibilityState === "visible";
    },
    emit(name: string, element: Element | null): void {
      // Promise 完成后分发事件；脱离原文档的元素改由 document 分发。
      enqueue(() => {
        const target =
          element?.isConnected && element.ownerDocument === document ? element : document;
        target.dispatchEvent(new EventConstructor(name, { bubbles: true, composed: true }));
      }, 0);
    },
    onToggle(): void {
      if (current && !page.present(current.element)) page.exit();
    },
    present(element: HTMLElement): boolean {
      return (
        element.isConnected &&
        element.ownerDocument === document &&
        element.matches(":popover-open")
      );
    },
    exit(notify = true): void {
      if (!current) return;
      const { element, restore } = current;
      current = undefined;
      observer.disconnect();
      element.removeEventListener("toggle", page.onToggle);
      // hidePopover 同步触发页面回调，布局恢复及回执完成前禁止重新进入。
      const wasEntering = entering;
      entering = true;
      try {
        restore();
        if (notify) report(false);
        page.emit("fullscreenchange", element);
      } finally {
        entering = wasEntering;
      }
    },
    invalidate(): void {
      eligible = false;
      page.exit();
    },
    reject(element: unknown): never {
      page.emit("fullscreenerror", element instanceof Element ? element : null);
      throw new TypeError("Element cannot enter pane fullscreen");
    },
    layout: {
      position: "fixed",
      top: "0",
      right: "0",
      bottom: "0",
      left: "0",
      width: "100vw",
      height: "100vh",
      "min-width": "0",
      "min-height": "0",
      "max-width": "none",
      "max-height": "none",
      "margin-top": "0",
      "margin-right": "0",
      "margin-bottom": "0",
      "margin-left": "0",
      transform: "none",
      translate: "none",
      scale: "none",
      rotate: "none",
      "box-sizing": "border-box",
    },

    display(element: HTMLElement): (() => void) | undefined {
      const { style } = element;
      const before = element.getAttribute("style");
      const saved = Object.entries(page.layout).map(([key, value]) => {
        const previous = style.getPropertyValue(key);
        const priority = style.getPropertyPriority(key);
        style.setProperty(key, value, "important");
        return { key, previous, priority, applied: style.getPropertyValue(key) };
      });
      const appliedStyle = element.getAttribute("style");
      const restoration = {
        restore(): void {
          if (element.matches(":popover-open")) hidePopover.call(element);
          if (element.getAttribute("popover") === "manual") element.removeAttribute("popover");
          if (element.getAttribute("style") === appliedStyle) {
            if (before === null) element.removeAttribute("style");
            else element.setAttribute("style", before);
          } else {
            for (const { key, previous, priority, applied } of saved) {
              if (
                style.getPropertyValue(key) === applied &&
                style.getPropertyPriority(key) === "important"
              ) {
                style.setProperty(key, previous, priority);
              }
            }
          }
        },
      };
      try {
        element.setAttribute("popover", "manual");
        showPopover.call(element);
        const { x, y, width, height } = element.getBoundingClientRect();
        if (
          page.present(element) &&
          Math.abs(x) < 1 &&
          Math.abs(y) < 1 &&
          // Electron 缩放时 CSS 视口尺寸可以是小数，innerWidth/Height 取整。
          Math.abs(width - innerWidth) < 1 &&
          Math.abs(height - innerHeight) < 1
        ) {
          return restoration.restore;
        }
      } catch {
        // 元素或现有页面布局不支持顶层呈现时，复原后按标准 API 拒绝。
      }
      restoration.restore();
      return undefined;
    },
  };

  Object.defineProperties(Document.prototype, {
    fullscreenEnabled: {
      ...Object.getOwnPropertyDescriptor(Document.prototype, "fullscreenEnabled"),
      get(this: Document): boolean {
        return this === document && page.allowed();
      },
    },
    fullscreenElement: {
      ...Object.getOwnPropertyDescriptor(Document.prototype, "fullscreenElement"),
      get(this: Document): Element | null {
        return this === document ? (current?.element ?? null) : null;
      },
    },
    exitFullscreen: {
      ...Object.getOwnPropertyDescriptor(Document.prototype, "exitFullscreen"),
      async value(this: Document): Promise<void> {
        if (this !== document || !current) throw new TypeError("No active fullscreen element");
        page.exit();
      },
    },
  });
  Object.defineProperty(Element.prototype, "requestFullscreen", {
    ...Object.getOwnPropertyDescriptor(Element.prototype, "requestFullscreen"),
    async value(this: Element): Promise<void> {
      if (
        entering ||
        !eligible ||
        away ||
        !page.visible() ||
        !page.allowed() ||
        !(this instanceof HTMLElement) ||
        !this.isConnected ||
        this.ownerDocument !== document
      )
        return page.reject(this);
      page.onToggle();
      if (current?.element === this) return;
      if (current || this.hasAttribute("popover")) return page.reject(this);
      // showPopover 会触发站点的 beforetoggle；锁住这次进入，避免监听器重入。
      entering = true;
      let restore: (() => void) | undefined;
      try {
        restore = page.display(this);
      } finally {
        entering = false;
      }
      if (!restore) return page.reject(this);
      if (!eligible || away || !page.visible()) {
        restore();
        return page.reject(this);
      }
      current = { element: this, restore };
      for (
        let root = this.getRootNode();
        root instanceof ShadowRoot;
        root = root.host.getRootNode()
      ) {
        observer.observe(root, { childList: true, subtree: true });
      }
      observer.observe(document, { childList: true, subtree: true });
      observer.observe(this, { attributes: true, attributeFilter: ["popover"] });
      this.addEventListener("toggle", page.onToggle);
      report(true);
      page.emit("fullscreenchange", this);
    },
  });

  document.addEventListener(
    "visibilitychange",
    (event) => {
      if (event.isTrusted && !page.visible()) page.exit();
    },
    true,
  );
  window.addEventListener(
    "pagehide",
    (event) => {
      if (!event.isTrusted) return;
      away = true;
      page.invalidate();
    },
    true,
  );
  window.addEventListener(
    "pageshow",
    (event) => {
      if (event.isTrusted) away = false;
    },
    true,
  );

  return (granted?: boolean): void => {
    if (granted === undefined) {
      page.exit();
    } else {
      eligible = false;
      page.exit(false);
      eligible = granted;
    }
  };
}
