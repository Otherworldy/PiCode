/**
 * project-catalog 模块公开契约：窗口 Host 持有的共享项目目录（成员、别名、目录顺序）。
 * 标签开合、标签顺序与焦点属于各端，不在这个契约里。
 */
import type { Event } from "@picode/rpc";
import { ServiceChannels } from "@picode/shared";
import { createServiceDescriptor } from "../descriptors.js";

export type ProjectCatalogMemberKind = "local" | "remote";

export interface ProjectCatalogMember {
  readonly id: string;
  readonly kind: ProjectCatalogMemberKind;
  readonly workspacePath: string;
  readonly workspaceIdentity?: string;
  /** 身份键：`workspaceIdentity?.trim() || workspacePath`；同一身份键只有一条成员。 */
  readonly workspaceKey: string;
  /** 共享别名；缺省表示按路径派生显示名。 */
  readonly alias?: string;
}

export interface ProjectCatalogSnapshot {
  /** 目录版本号；每次提交 +1，首次初始化为 1。 */
  readonly revision: number;
  readonly members: readonly ProjectCatalogMember[];
}

export interface ProjectCatalogRegisterInput {
  readonly kind: ProjectCatalogMemberKind;
  readonly workspacePath: string;
  readonly workspaceIdentity?: string;
  readonly alias?: string;
}

export interface ProjectCatalogRegisterResult {
  readonly member: ProjectCatalogMember;
  /** false 表示同一身份键已在目录中，本次没有改变任何状态。 */
  readonly created: boolean;
}

export interface ProjectCatalogRemoveResult {
  readonly member: ProjectCatalogMember;
  readonly index: number;
  /** 移除只作用于项目目录；文件、会话历史和别端已打开的标签保持不变。 */
  readonly effect: "directory-only";
}

export interface ProjectCatalogOpenTarget {
  readonly memberId: string;
  readonly kind: ProjectCatalogMemberKind;
  readonly workspacePath: string;
  readonly workspaceIdentity?: string;
  readonly workspaceKey: string;
}

/**
 * 交给插件与宿主组件的可信导航目标：只含目录成员 id 与类型，不含工作区路径或身份。
 * 真正开标签所需的地址由 Host 用 `resolveOpenTarget` 在内部解析，不转发给插件。
 */
export interface ProjectCatalogNavigationTarget {
  readonly memberId: string;
  readonly kind: ProjectCatalogMemberKind;
}

export type ProjectCatalogChange =
  | {
      readonly type: "member-registered";
      readonly member: ProjectCatalogMember;
      readonly index: number;
    }
  | {
      readonly type: "member-alias-changed";
      readonly member: ProjectCatalogMember;
      readonly previousAlias?: string;
    }
  | {
      readonly type: "member-reordered";
      readonly memberId: string;
      readonly fromIndex: number;
      readonly toIndex: number;
    }
  | {
      readonly type: "member-removed";
      readonly member: ProjectCatalogMember;
      readonly index: number;
    };

export interface ProjectCatalogChangeEvent {
  /** 提交序号，严格递增；事件按提交顺序广播，且在快照落盘之后。 */
  readonly revision: number;
  readonly change: ProjectCatalogChange;
}

export type ProjectCatalogErrorCode =
  | "member-not-found"
  | "invalid-workspace"
  | "invalid-position"
  | "revision-conflict";

export class ProjectCatalogError extends Error {
  readonly code: ProjectCatalogErrorCode;

  constructor(code: ProjectCatalogErrorCode, message: string) {
    super(message);
    this.name = "ProjectCatalogError";
    this.code = code;
  }
}

/**
 * 目录的唯一写入点。所有变更先落盘再广播；查询返回已提交的快照。
 * 目录与客户端布局分离，因此这里没有任何标签、焦点或文件/历史删除动作。
 */
export interface IProjectCatalogService {
  getSnapshot(): Promise<ProjectCatalogSnapshot>;
  readonly onChanged: Event<ProjectCatalogChangeEvent>;
  registerMember(input: ProjectCatalogRegisterInput): Promise<ProjectCatalogRegisterResult>;
  setMemberAlias(input: {
    readonly memberId: string;
    readonly alias?: string;
  }): Promise<ProjectCatalogMember>;
  reorderMember(input: {
    readonly memberId: string;
    readonly toIndex: number;
    readonly expectedRevision?: number;
  }): Promise<ProjectCatalogSnapshot>;
  removeMember(input: { readonly memberId: string }): Promise<ProjectCatalogRemoveResult>;
  /** 只解析寻址信息；开标签和焦点由发起端在本地完成。 */
  resolveOpenTarget(memberId: string): Promise<ProjectCatalogOpenTarget>;
  /** 插件可见的可信导航目标：成员存在性由 Host 校验，结果不含任何裸路径。 */
  resolveNavigationTarget(memberId: string): Promise<ProjectCatalogNavigationTarget>;
  dispose(): void;
}

/** 窗口 Host 的服务描述符：配对手机复用同一实例，不是第二份目录。 */
export const IProjectCatalogService = createServiceDescriptor<IProjectCatalogService>(
  ServiceChannels.ProjectCatalog,
);

/** 只在窗口 Host 的受信应用附件暴露；插件走单独的能力授权。 */
export type IProjectCatalogActionsService = Pick<
  IProjectCatalogService,
  "registerMember" | "setMemberAlias" | "reorderMember" | "removeMember" | "resolveOpenTarget"
>;

export const IProjectCatalogActionsService = createServiceDescriptor<IProjectCatalogActionsService>(
  ServiceChannels.ProjectCatalogActions,
);

/**
 * 受信附件的只读面：桌面窗口与配对手机只读同一份窗口 Host 目录。
 *
 * 只转发唯一所有者的快照与领域事件，没有登记、别名、排序、移除或解析打开目标的入口；
 * 那些写入口只在 Host 内部装配，插件端口也拿不到这条频道。
 */
export interface IProjectCatalogReadService {
  getSnapshot(): Promise<ProjectCatalogSnapshot>;
  readonly onChanged: Event<ProjectCatalogChangeEvent>;
}

/** 与所有者同一频道：附件看到的是它的只读投影，不是第二份目录。 */
export const IProjectCatalogReadService = createServiceDescriptor<IProjectCatalogReadService>(
  ServiceChannels.ProjectCatalog,
);
