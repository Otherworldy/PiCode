import type { WorkspaceTaskChangeDomain, WorkspaceTaskChangeFrame } from "@picode/shared";
import {
  createWorkspaceTaskChangeHub,
  type WorkspaceTaskChangeHub,
  type WorkspaceTaskChangeSource,
} from "./workspaceTaskChange.js";

/**
 * desktop-local 的领域 hub 装配（OpenSpec 4.4 的跨进程接线）。
 *
 * 一个领域一条 hub：`todoSource` / `automationSource` 注入给对应仓库，仓库提交后先进入 hub，
 * 再由本地 `publish` 变成 Host 私有帧。远端帧走 `deliver`，只回灌到对应 hub 的 `onDidChange`，
 * 不再产生发布帧，因此没有回声。
 *
 * 这里不保存队列、历史或最后一条失效；`publish` 缺席时只保留进程内 hub，桥保持 fail-closed。
 */
export interface WorkspaceTaskChangeDomainHubs {
  readonly todos: WorkspaceTaskChangeHub;
  readonly automations: WorkspaceTaskChangeHub;
  /** 注入 `TodoRepo` 的提交源：本地提交进 hub 后按 `todos` 领域发布。 */
  readonly todoSource: WorkspaceTaskChangeSource;
  /** 注入 `AutomationRepo` 的提交源：本地提交进 hub 后按 `automations` 领域发布。 */
  readonly automationSource: WorkspaceTaskChangeSource;
  /**
   * 处理一条来自其它进程的失效：只回灌对应 hub，不调用发布回调。
   * 返回是否找到并交付了对应领域；已释放、空键或未知领域返回 `false`。
   */
  deliver(frame: WorkspaceTaskChangeFrame): boolean;
  /** 结束两个 hub 的全部订阅与在途接收；幂等。 */
  dispose(): void;
}

export function createWorkspaceTaskChangeDomainHubs(options?: {
  publish?: (frame: WorkspaceTaskChangeFrame) => void;
}): WorkspaceTaskChangeDomainHubs {
  const todos = createWorkspaceTaskChangeHub();
  const automations = createWorkspaceTaskChangeHub();
  let disposed = false;
  /** 远端回灌期间抑制同领域的发布；跨领域监听器仍可正常发布。 */
  let delivering: WorkspaceTaskChangeDomain | null = null;

  const createSource = (
    domain: WorkspaceTaskChangeDomain,
    hub: WorkspaceTaskChangeHub,
  ): WorkspaceTaskChangeSource => ({
    onDidChange(workspaceKey, listener) {
      return hub.onDidChange(workspaceKey, listener);
    },
    emit(workspaceKey) {
      if (disposed) return;
      const key = workspaceKey.trim();
      if (!key) return;
      hub.emit(key);
      // 远端回灌已经在本进程内扇出过一次；同领域监听器不能把它再发回桥。
      if (delivering === domain) return;
      try {
        options?.publish?.({ domain, workspaceKey: key });
      } catch {
        // 发布是 best-effort：领域写入已经提交，不能因桥失败回滚或抛错。
      }
    },
  });

  return {
    todos,
    automations,
    todoSource: createSource("todos", todos),
    automationSource: createSource("automations", automations),
    deliver(frame) {
      if (disposed) return false;
      const key = frame.workspaceKey.trim();
      if (!key) return false;
      const hub =
        frame.domain === "todos" ? todos : frame.domain === "automations" ? automations : undefined;
      if (!hub) return false;
      delivering = frame.domain;
      try {
        // 用 emit 复用 hub 的本地扇出；发布回调只挂在 source 上，这里不会产生回声帧。
        hub.emit(key);
      } finally {
        delivering = null;
      }
      return true;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      todos.dispose();
      automations.dispose();
    },
  };
}
