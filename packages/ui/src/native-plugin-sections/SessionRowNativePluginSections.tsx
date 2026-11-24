import type { WorkspacePurpose } from "@picode/shared";
import { useCallback, useMemo } from "react";
import { useServices } from "@/hooks/useServices.js";
import { NativePluginSections } from "@/NativePluginSections.js";
import { resolveWorkspaceSectionTarget } from "@/native-plugin-sections/workspaceSection.js";
import { markTaskQueryCacheScopesStale } from "@/store/taskQueryCacheStore.js";

/**
 * 当前选中任务行的工作区原生区块。
 *
 * 任务行可能同时出现在时间线、置顶区和 purpose 分组里，但同一窗口只有一行是 active；
 * 只有 active 行把任务传进来，因此同一会话只会挂一次区块。挂载点由列表作为交互行的
 * 兄弟节点渲染，展开区块不会触发任务选中。
 *
 * 只有本窗口已打开标签的本地、非临时工作区才挂载：调用方只从已打开标签构造任务行，
 * 对话 purpose 的 app 管理临时 cwd 在这里排除。未打开的会话、远程工作区都不发
 * `listSections`，避免唤醒还没运行的 agent。
 */
export function SessionRowNativePluginSections({
  activeTask,
  workspacePurpose,
  as: Container = "li",
}: {
  activeTask:
    | {
        taskId: string;
        workspacePath: string;
        workspaceIdentity?: string | null | undefined;
        remoteSessionId?: string | null | undefined;
      }
    | null
    | undefined;
  workspacePurpose?: WorkspacePurpose | undefined;
  as?: "li" | "div";
}) {
  const { nativePluginPageService } = useServices();
  const { taskId, workspacePath, workspaceIdentity, remoteSessionId } = activeTask ?? {};
  // 行状态刷新频率较高，目标字段不变时保留打开的 Host 实例。
  const target = useMemo(
    () => resolveWorkspaceSectionTarget({
      workspacePath,
      workspaceIdentity,
      workspaceRemoteSessionId: remoteSessionId,
    }),
    [workspacePath, workspaceIdentity, remoteSessionId],
  );
  // 区块写回执没确认时按既有列表所有者路径标脏本工作区：任务行会像其它
  // pin/archive/unread 归属变化一样重读一次，渲染器不自己存第二份行状态。
  const refreshRowList = useCallback(() => {
    if (target) markTaskQueryCacheScopesStale([target]);
  }, [target]);
  if (!nativePluginPageService || !target || workspacePurpose === "conversation") return null;
  return (
    <Container data-testid="session-row-native-plugin-section" className="min-w-0">
      <NativePluginSections
        key={`session.row:${JSON.stringify(target)}:${taskId}`}
        onRefresh={refreshRowList}
        service={nativePluginPageService}
        sessionId={taskId}
        workspace={target}
        slot="session.row"
      />
    </Container>
  );
}
