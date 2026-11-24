import { HostResponseTypes, type WorkspaceTaskChangeFrame } from "@picode/shared";
import {
  createWorkspaceTaskChangeDomainHubs,
  type WorkspaceTaskChangeDomainHubs,
} from "@picode/services/node";

/**
 * desktop-local Host 侧的工作区任务失效桥（OpenSpec 4.4）。
 *
 * 出站：领域 hub 的本地提交转成一条 `workspace-task-change-publish`，只带领域与工作区键。
 * 入站：main 的 `workspace-task-change-deliver` 只回灌对应领域 hub；不再发布，因此没有回声。
 * 没有队列、历史、重放或待补发状态；释放后 publish/deliver 都变成 no-op。
 */
export interface WorkspaceTaskChangeHostBridge {
  readonly domains: WorkspaceTaskChangeDomainHubs;
  deliver(frame: WorkspaceTaskChangeFrame): boolean;
  dispose(): void;
}
export interface WorkspaceTaskChangeHostBridgeOptions {
  parentPort?: { postMessage(message: unknown): void } | null;
  logger?: { warn: (...args: unknown[]) => void };
}

export function createWorkspaceTaskChangeHostBridge(
  options: WorkspaceTaskChangeHostBridgeOptions = {},
): WorkspaceTaskChangeHostBridge {
  let disposed = false;

  const publish = (change: WorkspaceTaskChangeFrame): void => {
    if (disposed) return;
    try {
      options.parentPort?.postMessage({
        type: HostResponseTypes.WorkspaceTaskChangePublish,
        domain: change.domain,
        workspaceKey: change.workspaceKey,
      });
    } catch (error) {
      // main 正在退出/重建：一次失效丢失可以接受，不能让已提交的领域写入失败。
      options.logger?.warn("workspace task change publish failed", error);
    }
  };

  const domains = createWorkspaceTaskChangeDomainHubs({ publish });

  return {
    domains,
    deliver(frame) {
      if (disposed) return false;
      return domains.deliver(frame);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      domains.dispose();
    },
  };
}
