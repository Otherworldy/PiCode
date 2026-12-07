import type { WorkspaceTaskChangeFrame } from "@picode/shared";
import {
  createWorkspaceTaskChangeHub,
  type WorkspaceTaskChangeHub,
  type WorkspaceTaskChangeSource,
} from "./workspaceTaskChange.js";

/** desktop-local 的自动化提交信号。仓库提交后进入本地 hub，并由 Host 桥跨进程发布。 */
export interface WorkspaceTaskChangeDomainHubs {
  readonly automations: WorkspaceTaskChangeHub;
  /** 注入 `AutomationRepo` 的提交源：本地提交进 hub 后按 `automations` 领域发布。 */
  readonly automationSource: WorkspaceTaskChangeSource;
  /** 回灌其它进程的自动化失效，无回声。已释放、空键或未知领域返回 `false`。 */
  deliver(frame: WorkspaceTaskChangeFrame): boolean;
  /** 结束所有订阅与在途接收。 */
  dispose(): void;
}

export function createWorkspaceTaskChangeDomainHubs(options?: {
  publish?: (frame: WorkspaceTaskChangeFrame) => void;
}): WorkspaceTaskChangeDomainHubs {
  const automations = createWorkspaceTaskChangeHub();
  let disposed = false;
  let delivering = false;

  return {
    automations,
    automationSource: {
      onDidChange: automations.onDidChange,
      emit(workspaceKey) {
        if (disposed) return;
        const key = workspaceKey.trim();
        if (!key) return;
        automations.emit(key);
        // 来自其它进程的失效只在本地扇出，监听器也不能把它再发回桥。
        if (delivering) return;
        try {
          options?.publish?.({ domain: "automations", workspaceKey: key });
        } catch {
          // 发布是 best-effort：领域写入已经提交，不能因桥失败回滚或抛错。
        }
      },
    },
    deliver(frame) {
      if (disposed || frame.domain !== "automations") return false;
      const key = frame.workspaceKey.trim();
      if (!key) return false;
      const previousDelivering = delivering;
      delivering = true;
      try {
        automations.emit(key);
      } finally {
        delivering = previousDelivering;
      }
      return true;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      automations.dispose();
    },
  };
}
