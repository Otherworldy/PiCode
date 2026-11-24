/**
 * app 层端口：目录快照的唯一持久化入口、首次初始化来源与登记校验来源。
 * 端口不含任何标签、焦点或文件/历史动作，移除因此不可能越过目录边界。
 */
import type {
  ProjectCatalogMemberKind,
  ProjectCatalogRegisterInput,
  ProjectCatalogSnapshot,
} from "../contract.js";
import type { ProjectCatalogRestoredWorkspace } from "../domain/bootstrap.js";

/** 一次跨进程事务的结果：需要提交时返回新快照，否则保持现有记录。 */
export interface ProjectCatalogStoreTransaction<TResult> {
  readonly result: TResult;
  /** 需要落盘的新快照；null/undefined 表示本次事务不写入。 */
  readonly snapshot?: ProjectCatalogSnapshot | null;
}

export interface ProjectCatalogStore {
  /** 没有任何已落盘记录时返回 null；只有 app 层会调用 save/transact。 */
  load(): Promise<ProjectCatalogSnapshot | null>;
  save(snapshot: ProjectCatalogSnapshot): Promise<void>;
  /**
   * 跨进程原子读-改-写：load → operation → save 全部在同一把文件锁内完成。
   * 另一个窗口 Host 无法在本实例读取与落盘之间插入自己的提交。
   */
  transact<TResult>(
    operation: (
      current: ProjectCatalogSnapshot | null,
    ) => Promise<ProjectCatalogStoreTransaction<TResult>>,
  ): Promise<TResult>;
}

export interface ProjectCatalogBootstrapSource {
  /** 只在 store 没有记录时读一次，用于首次初始化。 */
  readRestoredWorkspaces(): Promise<readonly ProjectCatalogRestoredWorkspace[]>;
}

/** 宿主已解析的工作区引用；插件不能直接构造任意路径来登记。 */
export interface ProjectCatalogWorkspaceReference {
  readonly kind: ProjectCatalogMemberKind;
  readonly workspacePath: string;
  readonly workspaceIdentity?: string;
}

export interface ProjectCatalogWorkspaceResolver {
  /** 返回 null 表示该引用不是宿主实际登记的工作区，登记必须被拒绝。 */
  resolve(reference: ProjectCatalogWorkspaceReference): Promise<ProjectCatalogRegisterInput | null>;
}
