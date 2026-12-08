import {
  EmbeddedBrowserFullscreenChannels,
  isEmbeddedBrowserFullscreenState,
  type EmbeddedBrowserFullscreenCommand,
  type EmbeddedBrowserFullscreenState,
} from "@picode/shared";
import { logger } from "../logger.js";

let nextGeneration = 0;

export function bindEmbeddedBrowserFullscreen(
  webview: ElectronWebviewTag,
  project: (active: boolean) => void,
) {
  let ready = false;
  let hadReadyDocument = false;
  let eligible = false;
  let generation = 0;
  let state: EmbeddedBrowserFullscreenState | undefined;

  function send(command: EmbeddedBrowserFullscreenCommand) {
    const onError = (error: unknown) => {
      // 导航或换挂载时 Electron 可能先拆除 guest，旧文档随后自行清理。
      logger.debug("[browser-use] fullscreen guest message unavailable", { error: String(error) });
    };
    try {
      void webview.send(EmbeddedBrowserFullscreenChannels.Command, command).catch(onError);
    } catch (error) {
      onError(error);
    }
  }

  function bind(grant: boolean) {
    const hadBinding = generation !== 0;
    state = undefined;
    generation = ++nextGeneration;
    project(false);
    if (grant || hadBinding) send({ kind: "bind", generation, eligible: grant });
  }

  function onReady() {
    if (ready) return;
    ready = true;
    hadReadyDocument = true;
    if (eligible) bind(true);
  }

  function invalidate() {
    if (!ready) return;
    ready = false;
    if (eligible) bind(false);
  }

  function onNavigation(event: ElectronWebviewNavigationEvent) {
    if (event.isMainFrame && !event.isInPlace) invalidate();
  }

  function onLoadingStopped() {
    // 取消导航或命中页面缓存时，原有文档可能没有新的 dom-ready。
    if (hadReadyDocument) onReady();
  }

  function onCrashed() {
    hadReadyDocument = false;
    invalidate();
  }

  function onState(event: ElectronWebviewIpcMessageEvent) {
    if (event.channel !== EmbeddedBrowserFullscreenChannels.State || !ready || !eligible) return;
    const incoming = event.args[0];
    if (!isEmbeddedBrowserFullscreenState(incoming) || incoming.generation !== generation) return;
    // 每一代先由当前顶层文档确认空状态，再接受该文档的显示变化。
    if (state ? state.documentId !== incoming.documentId : incoming.active) return;
    state = incoming;
    project(incoming.active);
  }

  webview.addEventListener("did-start-navigation", onNavigation);
  webview.addEventListener("dom-ready", onReady);
  webview.addEventListener("did-stop-loading", onLoadingStopped);
  webview.addEventListener("render-process-gone", onCrashed);
  webview.addEventListener("ipc-message", onState);

  return {
    setEligible(value: boolean) {
      if (eligible === value) return;
      eligible = value;
      if (ready) bind(eligible);
    },
    exit() {
      if (state?.active) send({ kind: "exit", generation, documentId: state.documentId });
    },
    dispose() {
      invalidate();
      webview.removeEventListener("did-start-navigation", onNavigation);
      webview.removeEventListener("dom-ready", onReady);
      webview.removeEventListener("did-stop-loading", onLoadingStopped);
      webview.removeEventListener("render-process-gone", onCrashed);
      webview.removeEventListener("ipc-message", onState);
    },
  };
}
