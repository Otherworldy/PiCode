import type { NativePluginSessionPanelTarget } from "../contract.js";

/**
 * 任务行「会话插件面板」对话框的单实例目标。
 * 只存冻结目标，不存面板快照、授权或任务状态：面板读取仍由既有 hook 与端口负责。
 */
export interface NativePluginSessionPanelDialogRequest {
  requestId: number;
  target: NativePluginSessionPanelTarget;
}

type Listener = () => void;

const listeners = new Set<Listener>();
let current: NativePluginSessionPanelDialogRequest | null = null;
let nextRequestId = 1;

function notify(): void {
  for (const listener of listeners) listener();
}

/** 再次打开替换当前目标：对话框只服务一个会话，不同会话不叠加。 */
export function openNativePluginSessionPanelDialog(
  target: NativePluginSessionPanelTarget,
): number {
  const requestId = nextRequestId;
  nextRequestId += 1;
  current = { requestId, target: { ...target } };
  notify();
  return requestId;
}

/** 迟到的关闭（旧 requestId）不关掉后来打开的另一个会话。 */
export function closeNativePluginSessionPanelDialog(requestId: number): void {
  if (current?.requestId !== requestId) return;
  current = null;
  notify();
}

export function getCurrentNativePluginSessionPanelDialog(): NativePluginSessionPanelDialogRequest | null {
  return current;
}

export function subscribeNativePluginSessionPanelDialog(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
