/**
 * 项目目录的纯状态变换：成员身份、别名、目录顺序。
 * 这里不落盘、不广播、不接触标签或焦点；版本号与事件由 app 层提交时生成。
 */
import { resolveWorkspaceKey } from "@picode/shared";
import {
  ProjectCatalogError,
  type ProjectCatalogMember,
  type ProjectCatalogMemberKind,
} from "../contract.js";

export interface ProjectCatalogMemberConfig {
  readonly kind: ProjectCatalogMemberKind;
  readonly workspacePath: string;
  readonly workspaceIdentity?: string;
  readonly alias?: string;
}

/** 别名只保留显示用途的值；空串等于清除。 */
export function normalizeCatalogAlias(alias: string | undefined): string | undefined {
  const trimmed = alias?.trim();
  return trimmed ? trimmed : undefined;
}

function normalizeWorkspaceIdentity(workspaceIdentity: string | undefined): string | undefined {
  const trimmed = workspaceIdentity?.trim();
  return trimmed ? trimmed : undefined;
}

export function createCatalogMember(
  config: ProjectCatalogMemberConfig,
  createId: () => string,
): ProjectCatalogMember {
  // 路径原样保留（只用于路径操作），空白路径无法登记。
  if (!config.workspacePath.trim()) {
    throw new ProjectCatalogError("invalid-workspace", "项目路径不能为空");
  }
  const workspaceIdentity = normalizeWorkspaceIdentity(config.workspaceIdentity);
  const alias = normalizeCatalogAlias(config.alias);
  const member: ProjectCatalogMember = {
    id: createId(),
    kind: config.kind,
    workspacePath: config.workspacePath,
    workspaceKey: resolveWorkspaceKey({
      workspacePath: config.workspacePath,
      ...(workspaceIdentity ? { workspaceIdentity } : {}),
    }),
    ...(workspaceIdentity ? { workspaceIdentity } : {}),
    ...(alias ? { alias } : {}),
  };
  return member;
}

export function resolveCatalogMember(
  members: readonly ProjectCatalogMember[],
  memberId: string,
): ProjectCatalogMember {
  const member = members.find((item) => item.id === memberId);
  if (!member) {
    throw new ProjectCatalogError("member-not-found", `项目目录中不存在成员 ${memberId}`);
  }
  return member;
}

export interface CatalogInsertResult {
  readonly members: readonly ProjectCatalogMember[];
  readonly member: ProjectCatalogMember;
  readonly index: number;
  /** false 表示同一身份键已在目录中，本次没有任何状态变化。 */
  readonly created: boolean;
}

export function insertCatalogMember(
  members: readonly ProjectCatalogMember[],
  config: ProjectCatalogMemberConfig,
  createId: () => string,
): CatalogInsertResult {
  const member = createCatalogMember(config, createId);
  const existingIndex = members.findIndex((item) => item.workspaceKey === member.workspaceKey);
  if (existingIndex >= 0) {
    return { members, member: members[existingIndex]!, index: existingIndex, created: false };
  }
  return { members: [...members, member], member, index: members.length, created: true };
}

export interface CatalogAliasResult {
  readonly members: readonly ProjectCatalogMember[];
  readonly member: ProjectCatalogMember;
  readonly previousAlias?: string;
  readonly changed: boolean;
}

export function applyCatalogAlias(
  members: readonly ProjectCatalogMember[],
  memberId: string,
  alias: string | undefined,
): CatalogAliasResult {
  const current = resolveCatalogMember(members, memberId);
  const nextAlias = normalizeCatalogAlias(alias);
  if (nextAlias === current.alias) {
    return {
      members,
      member: current,
      ...(current.alias ? { previousAlias: current.alias } : {}),
      changed: false,
    };
  }
  const { alias: previousAlias, ...rest } = current;
  const updated: ProjectCatalogMember = nextAlias ? { ...rest, alias: nextAlias } : rest;
  return {
    members: members.map((item) => (item.id === memberId ? updated : item)),
    member: updated,
    ...(previousAlias ? { previousAlias } : {}),
    changed: true,
  };
}

export interface CatalogMoveResult {
  readonly members: readonly ProjectCatalogMember[];
  readonly fromIndex: number;
  readonly toIndex: number;
  readonly changed: boolean;
}

export function moveCatalogMember(
  members: readonly ProjectCatalogMember[],
  memberId: string,
  toIndex: number,
): CatalogMoveResult {
  const current = resolveCatalogMember(members, memberId);
  if (!Number.isInteger(toIndex) || toIndex < 0 || toIndex >= members.length) {
    throw new ProjectCatalogError("invalid-position", `目录位置 ${toIndex} 超出范围`);
  }
  const fromIndex = members.indexOf(current);
  if (fromIndex === toIndex) {
    return { members, fromIndex, toIndex, changed: false };
  }
  const next = [...members];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved!);
  return { members: next, fromIndex, toIndex, changed: true };
}

export interface CatalogRemoveResult {
  readonly members: readonly ProjectCatalogMember[];
  readonly member: ProjectCatalogMember;
  readonly index: number;
}

export function removeCatalogMember(
  members: readonly ProjectCatalogMember[],
  memberId: string,
): CatalogRemoveResult {
  const member = resolveCatalogMember(members, memberId);
  const index = members.indexOf(member);
  return { members: members.filter((item) => item.id !== memberId), member, index };
}
