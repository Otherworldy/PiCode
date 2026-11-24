import type { Event } from "@picode/rpc";
import type { ProjectCatalogChangeEvent } from "../contract.js";

/**
 * 窗口项目目录所有者的提交事件 → 观察层提交源的形状（`docs/specs/project-catalog-plugin-changes.md`）。
 *
 * 目录是窗口级的：一次提交对同一窗口里每一份 `project.row` 订阅都成立，因此这里**不按工作区键过滤**
 * ——重排会改变所有行的位置，按「这一行自己的成员没变」过滤会把真实变更丢掉。适配器不缓存、不合并且
 * 不重新编号：`revision` 原样取所有者已提交的序号，闩锁与合并仍由观察层负责。
 *
 * 结构上等价于 `WorkspaceChangeFeed`，但不反向依赖文件监听的实现模块。
 */
export interface ProjectCatalogChangeFeed {
  /** 订阅一次目录提交；返回幂等的取消函数。`workspaceKey` 只用于调用方归组，不参与过滤。 */
  onDidChange(workspaceKey: string, listener: (change: { revision: number }) => void): () => void;
}

export function createProjectCatalogChangeFeed(owner: {
  readonly onChanged: Event<ProjectCatalogChangeEvent>;
}): ProjectCatalogChangeFeed {
  return {
    onDidChange(_workspaceKey, listener) {
      const subscription = owner.onChanged((event) => listener({ revision: event.revision }));
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        subscription.dispose();
      };
    },
  };
}
