import type {
  ZCodeNativePluginPanelOperation,
  ZCodeNativePluginPanelSlot,
  ZCodeNativePluginPanelTarget,
} from "@picode/shared";
import type { NativePluginPanelRequestScope } from "../contract.js";

/**
 * 面板请求身份与迟到结果防护。
 *
 * 端口（services 实例）或会话变化后，旧请求的返回一律丢弃：面板是远端快照，迟到帧不能
 * 覆盖新会话、新端口或新 runtime 的视图。这里只做纯身份判定，不发请求、不持有快照。
 */
const portIds = new WeakMap<object, number>();
let nextPortId = 1;

/**
 * 端口实例（scoped services）的稳定标识。
 * 同一实例恒定，重连/换代后的新实例必然不同，因此请求身份能覆盖端口切换。
 */
export function readNativePluginPanelPortId(port: object): number {
  const existing = portIds.get(port);
  if (existing !== undefined) return existing;
  const id = nextPortId;
  nextPortId += 1;
  portIds.set(port, id);
  return id;
}

export function buildNativePluginPanelScopeKey(scope: NativePluginPanelRequestScope): string {
  return JSON.stringify([
    scope.workspaceKey,
    scope.remoteSessionId,
    scope.sessionId,
    scope.portId,
    scope.runtimeRevision,
  ]);
}

interface NativePluginPanelRequestTracker {
  /** 开始一次请求并取得序号；之前的序号立即失效。 */
  begin(): number;
  /** 只有仍是最新序号的返回可以交付。 */
  isCurrent(token: number): boolean;
  /** 卸载或目标变化：让所有在途请求失效。 */
  invalidate(): void;
}

export function createNativePluginPanelRequestTracker(): NativePluginPanelRequestTracker {
  let current = 0;
  return {
    begin: () => (current += 1),
    invalidate: () => {
      current += 1;
    },
    isCurrent: (token) => token === current,
  };
}

/** 面板目标的最小工作区形状：面板只按路径、身份与远端连接路由。 */
interface NativePluginPanelTargetWorkspace {
  workspacePath: string;
  workspaceIdentity?: string | null;
  remoteSessionId?: string | null;
}

/**
 * 扩展点只属于列举、打开与观察：`invoke`／`close`／`release` 认打开时签发的实例或水位，
 * 即使调用方给了 slot 也不写进续帧，避免改投其它挂载点。
 */
function withNativePluginPanelSlot(
  operation: ZCodeNativePluginPanelOperation,
  slot: ZCodeNativePluginPanelSlot | undefined,
): ZCodeNativePluginPanelOperation {
  if (slot === undefined) return operation;
  switch (operation.kind) {
    case "list":
    case "open":
    case "observe":
    case "await":
      return { ...operation, slot };
    default:
      return operation;
  }
}

/**
 * 组装一次面板目标。`slot` 缺省时不发该字段，Host 仍裁决 `session.panel`，
 * 因此旧调用方的语义不变；附件、身份与远端连接仍由端口 facade 决定。
 */
export function buildNativePluginPanelTarget(
  workspace: NativePluginPanelTargetWorkspace,
  sessionId: string,
  operation: ZCodeNativePluginPanelOperation,
  slot?: ZCodeNativePluginPanelSlot | undefined,
): ZCodeNativePluginPanelTarget {
  return {
    workspacePath: workspace.workspacePath,
    ...(workspace.workspaceIdentity ? { workspaceIdentity: workspace.workspaceIdentity } : {}),
    ...(workspace.remoteSessionId ? { remoteSessionId: workspace.remoteSessionId } : {}),
    sessionId,
    operation: withNativePluginPanelSlot(operation, slot),
  };
}
