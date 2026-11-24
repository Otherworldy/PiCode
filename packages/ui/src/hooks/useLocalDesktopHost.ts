import { isRemoteWorkspaceIdentity } from "@picode/shared";
import { useOptionalPlatform } from "@/hooks/usePlatform.js";

/**
 * 目标是否是本机 Desktop Host 的本地工作区。
 *
 * 成形状（v2）原生能力授权只在这样的目标上可达：手机远控与 Web 没有桌面专用平台端口，
 * 远端 workspace 带 remoteSessionId 或远端工作区身份。判断口径与插件页面沙箱一致，
 * 避免界面允许一个服务端必然拒绝的操作。
 */
export function resolveLocalDesktopHost(input: {
  /** 平台是否提供桌面专用端口（`IPlatformService.pluginSandbox`）。 */
  hasDesktopPort: boolean;
  remoteSessionId?: string | null;
  workspaceIdentity?: string | null;
}): boolean {
  return Boolean(
    input.hasDesktopPort &&
    !input.remoteSessionId &&
    !isRemoteWorkspaceIdentity(input.workspaceIdentity ?? ""),
  );
}

export function useLocalDesktopHost(input: {
  remoteSessionId?: string | null;
  workspaceIdentity?: string | null;
}): boolean {
  const platform = useOptionalPlatform();
  return resolveLocalDesktopHost({
    hasDesktopPort: Boolean(platform?.pluginSandbox),
    remoteSessionId: input.remoteSessionId,
    workspaceIdentity: input.workspaceIdentity,
  });
}
