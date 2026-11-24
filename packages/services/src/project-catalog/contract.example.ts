/**
 * 契约用法示例（类型检查用，不参与运行时装配）：
 * 插件动作或宿主组件只通过这个接口读写共享项目目录。
 */
import type { IProjectCatalogActionsService, IProjectCatalogReadService } from "./contract.js";

export async function exampleProjectCatalogUsage(
  catalog: IProjectCatalogActionsService & IProjectCatalogReadService,
) {
  const unsubscribe = catalog.onChanged((event) => {
    // 两端都只按递增 revision 增量更新自己的投影。
    if (event.change.type === "member-registered") {
      console.log(event.revision, event.change.member.workspaceKey);
    }
  });

  const { member } = await catalog.registerMember({
    kind: "local",
    workspacePath: "/path/to/project",
  });
  await catalog.setMemberAlias({ memberId: member.id, alias: "示例项目" });
  await catalog.reorderMember({ memberId: member.id, toIndex: 0 });

  // 打开只解析寻址信息；开标签与焦点由发起端在本地完成。
  const target = await catalog.resolveOpenTarget(member.id);
  // 移除只改目录，不删除工作区文件或会话历史。
  await catalog.removeMember({ memberId: member.id });

  unsubscribe.dispose();
  return target;
}
