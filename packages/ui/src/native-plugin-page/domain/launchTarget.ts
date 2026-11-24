import { isRemoteWorkspaceIdentity, type ZCodeNativePluginPageTarget } from "@picode/shared";

/**
 * 页面控制的精确目标与请求身份。
 *
 * target 只从调用处的工作区事实拼装，本模块不读授权、不发请求；请求序号与端口标识只用于
 * 判定迟到结果，不能替代宿主侧的授权复核。
 */

export type NativePluginPageWorkspace = ZCodeNativePluginPageTarget["workspace"];

export interface NativePluginPageWorkspaceInput {
  workspacePath: string;
  workspaceIdentity?: string | null;
  remoteSessionId?: string | null;
}

/**
 * 只有本地工作区可以打开原生页面：远端会话或远端身份不拼 target（Host 侧同样按
 * `unsupported-scope` 拒绝），因此客户端从一开始就不渲染入口，也不发请求。
 */
export function buildNativePluginPageWorkspace(
  input: NativePluginPageWorkspaceInput,
): NativePluginPageWorkspace | null {
  if (typeof input.workspacePath !== "string" || input.workspacePath.trim().length === 0) {
    return null;
  }
  if (input.remoteSessionId) return null;
  const identity = typeof input.workspaceIdentity === "string" ? input.workspaceIdentity.trim() : "";
  if (identity && isRemoteWorkspaceIdentity(identity)) return null;
  return { ...(identity ? { workspaceIdentity: identity } : {}), workspacePath: input.workspacePath };
}

/** 跨端隔离键：`workspaceIdentity?.trim() || workspacePath`。 */
export function nativePluginPageScopeKey(
  workspace: Pick<NativePluginPageWorkspace, "workspaceIdentity" | "workspacePath">,
): string {
  return workspace.workspaceIdentity?.trim() || workspace.workspacePath;
}

export interface NativePluginPageLaunchScope {
  portId: number;
  workspaceKey: string;
  workspacePath: string;
}

/** 请求身份键：工作区（身份 + 路径）与连接端口任一变化都换身份，旧结果不再交付。 */
export function buildNativePluginPageLaunchScopeKey(scope: NativePluginPageLaunchScope): string {
  return JSON.stringify([scope.portId, scope.workspaceKey, scope.workspacePath]);
}

const portIds = new WeakMap<object, number>();
let nextPortId = 1;

/**
 * 端口实例（`services` 访问器）的稳定标识：同一实例恒定，桌面 Host 重连或配对手机重新附着后
 * 必然不同，因此迟到回执不会渲染到新连接上。
 */
export function readNativePluginPagePortId(port: object): number {
  const existing = portIds.get(port);
  if (existing !== undefined) return existing;
  const id = nextPortId;
  nextPortId += 1;
  portIds.set(port, id);
  return id;
}

export interface NativePluginPageLaunchTracker {
  /** 开始一次请求并取得序号；之前的序号立即失效。 */
  begin(): number;
  /** 只有仍是最新序号的回执可以交付。 */
  isCurrent(token: number): boolean;
  /** 卸载或作用域变化：让所有在途请求失效。 */
  invalidate(): void;
}

export function createNativePluginPageLaunchTracker(): NativePluginPageLaunchTracker {
  let current = 0;
  return {
    begin: () => (current += 1),
    invalidate: () => {
      current += 1;
    },
    isCurrent: (token) => token === current,
  };
}