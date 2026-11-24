import type { ZCodeNativePluginWorkspaceSectionSlot } from "@picode/shared";
import { useMemo } from "react";
import { useServices } from "@/hooks/useServices.js";
import { resolveWorkspaceSectionTarget } from "@/native-plugin-sections/workspaceSection.js";
import { NativePluginSections } from "@/NativePluginSections.js";

/**
 * 工作区原生区块挂载。
 *
 * 待办与自动化表面与 Git、文件树共用同一套列表/打开/执行/关闭协议，服务访问与
 * 本地工作区判定在这里收口，调用方只声明槽位和工作区目标。换工作区时按目标重建列表，
 * 旧目标上的实例随卸载关闭。
 */
export function WorkspaceNativePluginSections({
  slot,
  memberId,
  workspacePath,
  workspaceIdentity,
  workspaceRemoteSessionId,
}: {
  slot: Exclude<ZCodeNativePluginWorkspaceSectionSlot, "plugins.detail">;
  /** 选中项目成员：只由 `project.menu` 的成员行给出，打开时冻结进实例。 */
  memberId?: string | null | undefined;
  workspacePath: string | null | undefined;
  workspaceIdentity?: string | null | undefined;
  workspaceRemoteSessionId?: string | null | undefined;
}) {
  const { nativePluginPageService } = useServices();
  // 父级行内编辑不改变区块目标，避免重复发现并关闭已展开的实例。
  const target = useMemo(
    () =>
      resolveWorkspaceSectionTarget({
        workspacePath,
        workspaceIdentity,
        workspaceRemoteSessionId,
      }),
    [workspacePath, workspaceIdentity, workspaceRemoteSessionId],
  );
  if (!nativePluginPageService || !target) return null;
  return (
    <NativePluginSections
      key={`${slot}:${JSON.stringify(target)}:${memberId?.trim() ?? ""}`}
      service={nativePluginPageService}
      workspace={target}
      slot={slot}
      {...(memberId?.trim() ? { memberId: memberId.trim() } : {})}
    />
  );
}
