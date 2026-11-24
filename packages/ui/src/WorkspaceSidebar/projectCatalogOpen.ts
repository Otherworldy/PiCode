import type { ProjectCatalogOpenTarget } from "@picode/services";
import { resolveWorkspaceKey } from "@picode/shared";
import type { WorkspaceTabState } from "@/store/tabStore.js";

/**
 * 目录成员「打开/聚焦」的计划：复用应用既有的标签匹配规则，不新增目录写入、连接或第二套身份判定。
 *
 * - 本端已有同身份键标签（`workspaceIdentity?.trim() || workspacePath`）：激活那一个标签；
 *   同路径不同身份不会被当成同一个标签。
 * - 本端没有标签且成员是本地：只开本地成员，不新建连接。
 * - 其它（远程成员或没有本地打开入口）：不可用，不新建标签、不建连接。
 *
 * 结果只留在本客户端：动作不写目录、不关闭别端标签、不跨端聚焦，也不产生第二份 `revision`。
 */
export type ProjectCatalogMemberOpenPlan =
  | { kind: "activateTab"; tabId: string }
  | { kind: "openLocal"; workspacePath: string }
  | { kind: "unavailable" };

export function planProjectCatalogMemberOpen(input: {
  target: ProjectCatalogOpenTarget;
  tabs: readonly WorkspaceTabState[];
}): ProjectCatalogMemberOpenPlan {
  const { target, tabs } = input;
  const tab = tabs.find((candidate) => resolveWorkspaceKey(candidate) === target.workspaceKey);
  if (tab) return { kind: "activateTab", tabId: tab.id };
  if (target.kind === "local") return { kind: "openLocal", workspacePath: target.workspacePath };
  return { kind: "unavailable" };
}