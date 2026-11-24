import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { NATIVE_PLUGIN_PAGE_CHANNEL_TOKEN_PATTERN } from "../contract.js";
import type {
  NativePluginPageChannel,
  NativePluginPageCopyTextExecutor,
  NativePluginPageFrameResolution,
  NativePluginPageSelectFileExecutor,
  NativePluginPageSelectFileResultFrame,
} from "../contract.js";
import {
  createNativePluginPageChannel,
  createNativePluginPageChannelToken,
} from "../domain/channel.js";
import {
  dismissNativePluginPageSelectFile,
  runNativePluginPageSelectFile,
  settleNativePluginPageSelectFile,
} from "../domain/fileSelection.js";
import { resolveNativePluginPageFrameSource } from "../domain/frameSource.js";
import { createNativePluginPageHostSettingsBridge } from "../domain/hostSettings.js";
import { NativePluginPageCopyTextPrompt } from "./NativePluginPageCopyTextPrompt.js";
import { NativePluginPageFileSelectionPrompt } from "./NativePluginPageFileSelectionPrompt.js";
import { NativePluginPageOpenFilePrompt } from "./NativePluginPageOpenFilePrompt.js";
import type { NativePluginPageFrameProps } from "./NativePluginPageFrame.types.js";
import { useNativePluginPageCopyTextHost } from "./useNativePluginPageCopyText.js";
import { useNativePluginPageWorkspaceFileOpen } from "./useNativePluginPageWorkspaceFileOpen.js";

export type { NativePluginPageFrameProps } from "./NativePluginPageFrame.types.js";

interface ResolvedFrame {
  channel: NativePluginPageChannel | null;
  resolution: NativePluginPageFrameResolution;
}

/**
 * 包内隔离页面的客户端宿主：只挂载宿主交付的隔离 origin 文档。
 *
 * 没有隔离帧来源时不渲染 iframe，也不回退到同源文档、`srcdoc`、`blob:` 或 `data:`；
 * 页面消息一律先经通道校验（来源窗口 → 不透明 origin → 协议 → 令牌 → 实例），通过后才回调宿主。
 * 组件是纯客户端渲染，不参与服务端渲染。
 */
export function NativePluginPageFrame({
  allowedSchemes,
  appOrigin,
  binding,
  channelToken,
  copyText,
  createFrameSource,
  openWorkspaceFile,
  onClose,
  onReady,
  onRejected,
  onResize,
  selectFile,
  settingsService,
  title,
}: NativePluginPageFrameProps) {
  const { intl } = useZCodeIntl();
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const callbacks = useRef({ onClose, onReady, onRejected, onResize });
  useEffect(() => {
    callbacks.current = { onClose, onReady, onRejected, onResize };
  }, [onClose, onReady, onRejected, onResize]);
  const selectFileRef = useRef<NativePluginPageSelectFileExecutor | undefined>(selectFile);
  useEffect(() => {
    selectFileRef.current = selectFile;
  }, [selectFile]);
  const copyTextRef = useRef<NativePluginPageCopyTextExecutor | undefined>(copyText);
  useEffect(() => {
    copyTextRef.current = copyText;
  }, [copyText]);
  const selectionPort = useRef<MessagePort | null>(null);
  const selectFileBusy = useRef(false);
  const copyTextHost = useNativePluginPageCopyTextHost();
  // 稳定引用：消息监听 effect 只依赖这两个，不因 hook 返回值每次重渲染而重装监听。
  const {
    accept: acceptCopyText,
    dispose: disposeCopyTextHost,
    release: releaseCopyText,
  } = copyTextHost;
  const [pendingSelectFile, setPendingSelectFile] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const resolvedAppOrigin =
    appOrigin ?? (typeof window === "undefined" ? "" : window.location.origin);

  const resolved = useMemo<ResolvedFrame>(() => {
    const token = channelToken ?? createNativePluginPageChannelToken();
    if (!NATIVE_PLUGIN_PAGE_CHANNEL_TOKEN_PATTERN.test(token)) {
      return { channel: null, resolution: { ok: false, issue: "unavailable" } };
    }
    const resolution = resolveNativePluginPageFrameSource({
      allowedSchemes,
      appOrigin: resolvedAppOrigin,
      source: createFrameSource(token),
    });
    return {
      channel: resolution.ok ? createNativePluginPageChannel({ binding, token }) : null,
      resolution,
    };
  }, [allowedSchemes, binding, channelToken, createFrameSource, resolvedAppOrigin]);

  const { channel, resolution } = resolved;
  const loadedChannel = useRef<NativePluginPageChannel | null>(null);
  const fileOpenHost = useNativePluginPageWorkspaceFileOpen(channel);
  const { accept: acceptFileOpen, release: releaseFileOpen, remember: rememberFile } = fileOpenHost;

  // iframe 导航会复用窗口代理，结果只发往请求文档转交的端口。
  const closeSelectionPort = useCallback(() => {
    const port = selectionPort.current;
    selectionPort.current = null;
    port?.close();
  }, []);
  const postSelectFileFrame = useCallback(
    (frame: NativePluginPageSelectFileResultFrame) => {
      try {
        if (selectionPort.current) {
          rememberFile(frame.result);
          selectionPort.current.postMessage(frame);
        }
      } finally {
        closeSelectionPort();
      }
    },
    [closeSelectionPort, rememberFile],
  );

  const hostSettingsBridge = useMemo(
    () =>
      channel && settingsService
        ? createNativePluginPageHostSettingsBridge({
            channel,
            instanceId: binding.instanceId,
            schedule: (dispose) => {
              const timer = setTimeout(dispose, 0);
              return () => clearTimeout(timer);
            },
            service: settingsService,
          })
        : null,
    [binding.instanceId, channel, settingsService],
  );

  // Strict Mode 会同步重跑 effect：先取消挂起的释放，保留有效端口与同一份租约。
  useEffect(() => {
    if (!hostSettingsBridge) return;
    hostSettingsBridge.retain();
    return () => hostSettingsBridge.release();
  }, [hostSettingsBridge]);

  useEffect(() => {
    if (!channel) return;
    const handleMessage = (event: MessageEvent) => {
      const firstReady = channel.state === "pending";
      const result = channel.accept({
        event: { data: event.data, origin: event.origin, source: event.source },
        expectedSource: frameRef.current?.contentWindow ?? null,
      });
      if (!result.accepted) {
        closeTransferredPorts(event.ports);
        callbacks.current.onRejected?.(result.code);
        return;
      }
      if (result.message.type === "ready") {
        // 首个 ready 固定协商结果；重复 ready 携带的端口直接关闭，不替换已接管端口。
        if (!firstReady) {
          closeTransferredPorts(event.ports);
          return;
        }
        const transferred = event.ports.length === 1 ? event.ports[0] : undefined;
        if (result.message.hostSettingsEvents === true && transferred && hostSettingsBridge) {
          hostSettingsBridge.adoptPort(transferred);
        } else {
          closeTransferredPorts(event.ports);
        }
        callbacks.current.onReady?.(binding.instanceId);
        return;
      }
      // 选择请求：只在宿主宣告可用（注入了执行器）时渲染确认条；否则如实结算不可用。
      if (result.message.type === "selectFileRequest") {
        const requestId = result.message.requestId;
        const port = event.ports.length === 1 ? event.ports[0] : undefined;
        if (!port) {
          channel.fileSelection.release(requestId);
          closeTransferredPorts(event.ports);
          callbacks.current.onRejected?.("malformed");
          return;
        }
        selectionPort.current = port;
        if (!selectFileRef.current) {
          settleNativePluginPageSelectFile({
            channel,
            isDocumentCurrent: () => selectionPort.current === port,
            post: postSelectFileFrame,
            requestId,
            result: {
              intent: "select-file",
              reason: "file-selection-unavailable",
              status: "unavailable",
            },
          });
          return;
        }
        setPendingSelectFile(requestId);
        return;
      }
      // 复制请求：与 select-file 同一套传输；授权复核、确认条与同步写入都在宿主 hook 里。
      if (result.message.type === "copyTextRequest") {
        const { requestId, text } = result.message;
        const port = event.ports.length === 1 ? event.ports[0] : undefined;
        if (!port) {
          channel.copyText.release(requestId);
          closeTransferredPorts(event.ports);
          callbacks.current.onRejected?.("malformed");
          return;
        }
        acceptCopyText({ channel, executor: copyTextRef.current, port, requestId, text });
        return;
      }
      if (result.message.type === "openWorkspaceFileRequest") {
        const port = event.ports.length === 1 ? event.ports[0] : undefined;
        if (!port) {
          closeTransferredPorts(event.ports);
          callbacks.current.onRejected?.("malformed");
        } else if (!acceptFileOpen({ channel, executor: openWorkspaceFile, port, message: result.message })) {
          callbacks.current.onRejected?.("request-pending");
        }
        return;
      }
      // 控制帧与窗口上的迟到 ACK 都不携带端口；有则关闭，避免遗留端点。
      closeTransferredPorts(event.ports);
      if (result.message.type === "resize") {
        callbacks.current.onResize?.(result.message.height);
        return;
      }
      // 新增的 ACK 不是关闭信号；只对显式 close 关闭通道，避免类型扩展后被误当成关闭。
      if (result.message.type !== "close") return;
      // 页面主动关闭：立刻作废通道并释放设置端口，之后同实例的迟到帧一律按 channel-closed 丢弃。
      channel.close();
      closeSelectionPort();
      releaseCopyText(channel);
      releaseFileOpen();
      setPendingSelectFile(null);
      hostSettingsBridge?.dispose();
      callbacks.current.onClose?.(result.message.reason);
    };
    window.addEventListener("message", handleMessage);
    // 移除唯一接收者即可终止旧通道；Strict Mode 可能在帧仍存活时重建此监听器。
    return () => window.removeEventListener("message", handleMessage);
  }, [
    acceptCopyText,
    acceptFileOpen,
    binding.instanceId,
    channel,
    closeSelectionPort,
    hostSettingsBridge,
    openWorkspaceFile,
    postSelectFileFrame,
    releaseCopyText,
    releaseFileOpen,
  ]);
  useEffect(() => closeSelectionPort, [channel, closeSelectionPort]);
  useEffect(() => disposeCopyTextHost, [channel, disposeCopyTextHost]);

  // 文档替换：旧请求属于旧文档，只清空待处理项，不投递任何帧。
  const releasePendingSelectFile = () => {
    const pending = channel?.fileSelection.request;
    if (pending) channel?.fileSelection.release(pending);
    closeSelectionPort();
    setPendingSelectFile(null);
  };

  const handleConfirmSelectFile = (event: MouseEvent<HTMLButtonElement>) => {
    // 只接受宿主按钮的真实点击：脚本派发的事件不打开选择框、也不结算。
    if (!event.nativeEvent.isTrusted) return;
    const executor = selectFileRef.current;
    const port = selectionPort.current;
    const requestId = channel?.fileSelection.request;
    if (!channel || !executor || !port || !requestId || selectFileBusy.current) return;
    selectFileBusy.current = true;
    setConfirming(true);
    void runNativePluginPageSelectFile({
      channel,
      execute: executor,
      isDocumentCurrent: () => selectionPort.current === port,
      post: postSelectFileFrame,
      requestId,
      trusted: true,
    }).finally(() => {
      selectFileBusy.current = false;
      setConfirming(false);
      setPendingSelectFile(channel.fileSelection.request);
    });
  };

  const handleDismissSelectFile = () => {
    const requestId = channel?.fileSelection.request;
    const port = selectionPort.current;
    if (!channel || !port || !requestId) return;
    dismissNativePluginPageSelectFile({
      channel,
      isDocumentCurrent: () => selectionPort.current === port,
      post: postSelectFileFrame,
      requestId,
    });
    setPendingSelectFile(channel.fileSelection.request);
  };

  if (!resolution.ok) {
    return (
      <div
        className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-2 py-1.5 text-ui-sm text-destructive"
        data-issue={resolution.issue}
        data-testid="native-plugin-page-unavailable"
        role="alert"
      >
        <span>{intl.formatMessage({ id: "pluginUi.page.unavailable" })}</span>
        <code className="font-mono text-ui-xs">{resolution.issue}</code>
      </div>
    );
  }

  return (
    <div className="relative h-full w-full">
      <iframe
        allow=""
        className="h-full w-full border-0 bg-transparent"
        data-instance-id={binding.instanceId}
        data-testid="native-plugin-page-frame"
        onLoad={() => {
          if (loadedChannel.current === channel) {
            // iframe 的窗口代理跨文档复用，后续加载时回收旧文档的端口。
            hostSettingsBridge?.dispose();
            releasePendingSelectFile();
            releaseCopyText(channel);
            releaseFileOpen();
          }
          loadedChannel.current = channel;
        }}
        ref={frameRef}
        referrerPolicy="no-referrer"
        sandbox={resolution.sandbox}
        src={resolution.source.url}
        title={title}
      />
      {channel && pendingSelectFile ? (
        <NativePluginPageFileSelectionPrompt
          busy={confirming}
          onConfirm={handleConfirmSelectFile}
          onDismiss={handleDismissSelectFile}
        />
      ) : null}
      {channel && copyTextHost.pending ? (
        <NativePluginPageCopyTextPrompt
          busy={copyTextHost.busy}
          onConfirm={(event) => copyTextHost.confirm(event, copyTextRef.current)}
          onDismiss={copyTextHost.dismiss}
          text={copyTextHost.pending.text}
        />
      ) : null}
      {fileOpenHost.prompt ? (
        <NativePluginPageOpenFilePrompt
          {...fileOpenHost.prompt}
          onConfirm={(event) => fileOpenHost.confirm(event, openWorkspaceFile)}
          onDismiss={fileOpenHost.dismiss}
        />
      ) : null}
    </div>
  );
}

/** 关闭随消息转移的端口；重复关闭或页面侧已分离都不应抛到消息处理路径。 */
function closeTransferredPorts(ports: readonly MessagePort[]): void {
  for (const port of ports) {
    try {
      port.close();
    } catch {
      // 页面侧或宿主已先关闭；关闭端口不应中断消息处理。
    }
  }
}
