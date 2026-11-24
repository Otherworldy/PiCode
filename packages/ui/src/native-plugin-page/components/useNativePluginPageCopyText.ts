import { useCallback, useRef, useState, type MouseEvent } from "react";
import type {
  NativePluginPageChannel,
  NativePluginPageCopyTextExecutor,
  NativePluginPageCopyTextResultFrame,
} from "../contract.js";
import {
  applyNativePluginPageCopyTextAuthorization,
  dismissNativePluginPageCopyText,
  runNativePluginPageCopyText,
  settleNativePluginPageCopyText,
} from "../domain/copyText.js";

/** 一条已受理、正在等用户确认的复制请求。 */
export interface NativePluginPagePendingCopyText {
  requestId: string;
  text: string;
}

export interface NativePluginPageCopyTextHost {
  /** 当前渲染确认条的请求；没有时为 `null`。 */
  readonly pending: NativePluginPagePendingCopyText | null;
  /** 写入进行中：确认按钮禁用，不接受第二次手势。 */
  readonly busy: boolean;
  /**
   * 接管一条已受理的 `copyTextRequest`：绑定请求文档转交的专用端口，先做活体授权复核，通过后才渲染确认条。
   * 没有执行器时立刻结算 `unavailable` / `clipboard-unavailable`（未宣告或本机没有安全上下文剪贴板）。
   */
  accept(input: {
    channel: NativePluginPageChannel;
    executor: NativePluginPageCopyTextExecutor | undefined;
    port: MessagePort;
    requestId: string;
    text: string;
  }): void;
  /** 宿主按钮的真实点击：写入与点击在同一个任务里，见 `runNativePluginPageCopyText`。 */
  confirm(
    event: MouseEvent<HTMLButtonElement>,
    executor: NativePluginPageCopyTextExecutor | undefined,
  ): void;
  /** 用户取消：结算 `rejected` / `gesture-missing`，不写剪贴板。 */
  dismiss(): void;
  /** 文档替换或通道关闭：释放端口与待处理项，不发帧。 */
  release(channel: NativePluginPageChannel | null): void;
  /** 卸载：只回收端口与本地状态。 */
  dispose(): void;
}

/**
 * 隔离页 copy-text 的宿主侧状态机：专用端口、待处理项、授权复核与一次性结算都在这里，
 * 组件只负责渲染确认条。顺序约束（先授权再显示、点击任务里写剪贴板）由 `domain/copyText.ts` 保证。
 */
export function useNativePluginPageCopyTextHost(): NativePluginPageCopyTextHost {
  const portRef = useRef<MessagePort | null>(null);
  const channelRef = useRef<NativePluginPageChannel | null>(null);
  const busyRef = useRef(false);
  const [pending, setPending] = useState<NativePluginPagePendingCopyText | null>(null);
  const [busy, setBusy] = useState(false);

  const closePort = useCallback(() => {
    const port = portRef.current;
    portRef.current = null;
    port?.close();
  }, []);

  const post = useCallback(
    (frame: NativePluginPageCopyTextResultFrame) => {
      try {
        portRef.current?.postMessage(frame);
      } finally {
        closePort();
      }
    },
    [closePort],
  );

  const accept = useCallback<NativePluginPageCopyTextHost["accept"]>(
    ({ channel, executor, port, requestId, text }) => {
      channelRef.current = channel;
      portRef.current = port;
      const isDocumentCurrent = () => portRef.current === port;
      if (!executor) {
        settleNativePluginPageCopyText({
          channel,
          isDocumentCurrent,
          post,
          requestId,
          result: { intent: "copy-text", reason: "clipboard-unavailable", status: "unavailable" },
        });
        return;
      }
      void (async () => {
        // 显示确认条之前复核授权：投影只是打开那一刻的事实，撤权与换代要重新问一次。
        let authorized = false;
        try {
          authorized = (await executor.authorize()) === true;
        } catch {
          authorized = false;
        }
        // 复核期间请求被释放、文档被替换或通道关闭时，这个结论已经失效：不渲染确认条、不发帧。
        const settled = applyNativePluginPageCopyTextAuthorization({
          authorized,
          channel,
          isDocumentCurrent,
          post,
          requestId,
        });
        if (settled === "pending") setPending({ requestId, text });
      })();
    },
    [post],
  );

  const confirm: NativePluginPageCopyTextHost["confirm"] = (event, executor) => {
    // 只接受宿主按钮的真实点击：脚本派发的事件不写剪贴板、也不结算。
    if (!event.nativeEvent.isTrusted) return;
    const channel = channelRef.current;
    const port = portRef.current;
    const requestId = channel?.copyText.request;
    if (!channel || !executor || !port || !requestId || pending?.requestId !== requestId) return;
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    void runNativePluginPageCopyText({
      channel,
      execute: (payload) => executor.run(payload),
      isDocumentCurrent: () => portRef.current === port,
      post,
      requestId,
      text: pending.text,
      trusted: true,
    }).finally(() => {
      busyRef.current = false;
      setBusy(false);
      // 已结算的请求不再是当前待处理项；仍匹配时保留确认条（写入失败可以重试）。
      setPending((current) =>
        current && channel.copyText.request === current.requestId ? current : null,
      );
    });
  };

  const dismiss: NativePluginPageCopyTextHost["dismiss"] = () => {
    const channel = channelRef.current;
    const port = portRef.current;
    const requestId = channel?.copyText.request;
    if (!channel || !port || !requestId) return;
    dismissNativePluginPageCopyText({
      channel,
      isDocumentCurrent: () => portRef.current === port,
      post,
      requestId,
    });
    setPending((current) => (channel.copyText.request === current?.requestId ? current : null));
  };

  const release = useCallback<NativePluginPageCopyTextHost["release"]>(
    (channel) => {
      const pendingRequest = channel?.copyText.request;
      if (pendingRequest) channel?.copyText.release(pendingRequest);
      closePort();
      setPending(null);
    },
    [closePort],
  );

  const dispose = useCallback(() => {
    closePort();
    setPending(null);
  }, [closePort]);

  return { accept, busy, confirm, dismiss, dispose, pending, release };
}
