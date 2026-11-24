import { useCallback, useEffect, useRef, useState, type MouseEvent } from "react";
import {
  parsePluginScopedPlatformIntentResult,
  type PluginScopedPlatformIntentResult,
} from "@picode/shared";
import type {
  NativePluginPageChannel,
  NativePluginPageOpenWorkspaceFileRequestMessage,
} from "../contract.js";

export type NativePluginPageWorkspaceFileOpen =
  | { status: "available"; run(input: { referenceId: string; isCurrent: () => boolean }): Promise<PluginScopedPlatformIntentResult> }
  | { status: "unavailable"; reason: "workspace-host-requires-desktop-client" | "open-workspace-file-unavailable" };

interface PendingOpen {
  channel: NativePluginPageChannel;
  message: NativePluginPageOpenWorkspaceFileRequestMessage;
  port: MessagePort;
  displayName: string;
  running: boolean;
}

const intent = "open-workspace-file";
const failed = { intent, status: "failed", reason: "open-failed" } as const;
const dismissed = { intent, status: "rejected", reason: "gesture-missing" } as const;
const referenceLimit = 64;

function answer(port: MessagePort, message: NativePluginPageOpenWorkspaceFileRequestMessage, result: PluginScopedPlatformIntentResult) {
  const { channel, instanceId, protocol, requestId, version } = message;
  try {
    port.postMessage({ channel, instanceId, protocol, requestId, version, type: "openWorkspaceFileResult", result });
  } catch {
    // 插件文档可能已销毁；不尝试改向窗口发送或重试。
  } finally {
    port.close();
  }
}

export function useNativePluginPageWorkspaceFileOpen(channel: NativePluginPageChannel | null) {
  const pending = useRef<PendingOpen | null>(null);
  const displayNames = useRef(new Map<string, string>());
  const [prompt, setPrompt] = useState<{ displayName: string; busy: boolean } | null>(null);
  const release = useCallback(() => {
    const request = pending.current;
    pending.current = null;
    request?.port.close();
    displayNames.current.clear();
    setPrompt(null);
  }, []);
  useEffect(() => release, [channel, release]);

  const remember = useCallback((result: PluginScopedPlatformIntentResult) => {
    if (result.status !== "selected" || result.reference.source !== "workspace") return;
    const { referenceId, displayName } = result.reference;
    const names = displayNames.current;
    names.set(referenceId, displayName);
    if (names.size > referenceLimit) {
      const oldest = names.keys().next().value;
      if (oldest !== undefined) names.delete(oldest);
    }
  }, []);

  const accept = useCallback((input: {
    channel: NativePluginPageChannel;
    executor: NativePluginPageWorkspaceFileOpen | undefined;
    message: NativePluginPageOpenWorkspaceFileRequestMessage;
    port: MessagePort;
  }) => {
    const { channel, executor, message, port } = input;
    if (pending.current) {
      port.close();
      return false;
    }
    if (executor?.status !== "available") {
      answer(port, message, { intent, status: "unavailable", reason: executor?.reason ?? "open-workspace-file-unavailable" });
      return true;
    }
    const displayName = displayNames.current.get(message.referenceId);
    if (!displayName) {
      answer(port, message, { intent, status: "rejected", reason: "reference-unknown" });
      return true;
    }
    pending.current = { channel, message, port, displayName, running: false };
    setPrompt({ displayName, busy: false });
    return true;
  }, []);

  function settle(request: PendingOpen, result: PluginScopedPlatformIntentResult) {
    if (pending.current !== request || request.channel.state !== "ready") return;
    pending.current = null;
    setPrompt(null);
    const parsed = parsePluginScopedPlatformIntentResult(result);
    answer(request.port, request.message, parsed?.intent === intent ? parsed : failed);
  }

  function confirm(event: MouseEvent<HTMLButtonElement>, executor: NativePluginPageWorkspaceFileOpen | undefined) {
    const request = pending.current;
    if (!event.nativeEvent.isTrusted || !request || request.running || executor?.status !== "available") return;
    const isCurrent = () => pending.current === request && request.channel.state === "ready";
    request.running = true;
    setPrompt({ displayName: request.displayName, busy: true });
    void executor.run({ referenceId: request.message.referenceId, isCurrent }).then(
      (result) => settle(request, result),
      () => settle(request, failed),
    );
  }

  function dismiss() {
    const request = pending.current;
    if (request && !request.running) settle(request, dismissed);
  }

  return { accept, confirm, dismiss, prompt, release, remember };
}
