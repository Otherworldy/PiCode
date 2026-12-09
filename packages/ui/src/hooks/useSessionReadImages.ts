import { useMemo, useSyncExternalStore } from "react";
import { useServices } from "@/hooks/useServices.js";
import type { ReadImageBinding } from "@/ToolCallBlocks/renderers/readImageContext.js";
import {
  createReadImageQueue,
  readImageDataUrl,
} from "@/ToolCallBlocks/renderers/readImageLoader.js";
import type { PaneWorkspaceScope } from "@/v4/paneLayoutStore.js";
import { acquireSessionsIndex, releaseSessionsIndex } from "@/v4/sessionsIndexRegistry.js";

const noDirectory = () => undefined;
const noSubscription = () => noDirectory;

export function useSessionReadImages(
  scope: PaneWorkspaceScope | undefined,
  sessionId: string | null,
  showThumbnails: boolean,
): ReadImageBinding | null {
  // 只使用已经解析并挂载当前 pane 的 ServiceProvider，不按 active workspace 重选 Host。
  const { fileService, zcodeAgentService } = useServices();
  const owner = useMemo(() => {
    if (!scope || !sessionId || !fileService) return null;
    const { workspacePath, workspaceIdentity, remoteSessionId } = scope;
    const indexScope = {
      workspaceKey: workspaceIdentity?.trim() || workspacePath,
      workspacePath,
      workspaceIdentity,
      endpointKey: remoteSessionId,
    };
    let index: ReturnType<typeof acquireSessionsIndex> | null = null;
    return {
      fileScope: { workspacePath, workspaceIdentity, workspaceRemoteSessionId: remoteSessionId },
      queue: createReadImageQueue((path) => readImageDataUrl(fileService, path)),
      subscribeDirectory(notify: () => void) {
        const store = acquireSessionsIndex(indexScope, zcodeAgentService);
        index = store;
        const off = store.subscribe(notify);
        return () => {
          off();
          index = null;
          releaseSessionsIndex(indexScope, store);
        };
      },
      directory() {
        // 只有所属 endpoint 的 sessions-index 已确认该 session 时，缺省 cwd 才代表 workspace。
        // 未到帧的历史相对路径不可用当前草稿目录或同 ID 的其他 Host 记录猜测。
        const summary = index?.getState().sessions.get(sessionId);
        return index?.getStatus() === "live" && summary
          ? (summary.workingDirectory ?? workspacePath)
          : undefined;
      },
    };
  }, [fileService, scope, sessionId, zcodeAgentService]);
  const workingDirectory = useSyncExternalStore(
    owner?.subscribeDirectory ?? noSubscription,
    owner?.directory ?? noDirectory,
    noDirectory,
  );
  return useMemo(
    () =>
      owner
        ? {
            scope: { ...owner.fileScope, workingDirectory },
            queue: showThumbnails ? owner.queue : undefined,
          }
        : null,
    [owner, workingDirectory, showThumbnails],
  );
}
