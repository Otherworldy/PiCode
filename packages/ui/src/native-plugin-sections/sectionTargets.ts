import type {
  ZCodeNativePluginPageTarget,
  ZCodeNativePluginWorkspaceSectionSlot,
} from "@picode/shared";

type Workspace = ZCodeNativePluginPageTarget["workspace"];

/**
 * 区块列举目标。`plugins.detail` 必须带被查看的已安装插件；其它槽位不带该字段。
 * 目标不完整时不发请求（返回 `undefined`），避免退化成「列出所有插件的区块」。
 */
export function sectionListTarget(input: {
  workspace: Workspace;
  pluginId?: string | undefined;
  slot?: ZCodeNativePluginWorkspaceSectionSlot | undefined;
  installedPluginId?: string | undefined;
}): ZCodeNativePluginPageTarget | undefined {
  if (input.slot === "plugins.detail") {
    const installedPluginId = input.installedPluginId?.trim();
    return installedPluginId
      ? {
          kind: "listSections",
          workspace: input.workspace,
          slot: "plugins.detail",
          installedPluginId,
        }
      : undefined;
  }
  if (input.slot) {
    if (input.installedPluginId !== undefined) return undefined;
    return { kind: "listSections", workspace: input.workspace, slot: input.slot };
  }
  if (input.installedPluginId !== undefined || !input.pluginId) return undefined;
  return { kind: "listSections", workspace: input.workspace, pluginId: input.pluginId };
}

/**
 * 列举结果按目标插件再过滤一次：`plugins.detail` 只投影被查看插件自己的区块，
 * 服务端即使回传别的插件项也不会被渲染。
 */
export function installedPluginSections<T extends { pluginId: string }>(
  sections: readonly T[],
  installedPluginId: string | undefined,
): T[] {
  return installedPluginId === undefined
    ? [...sections]
    : sections.filter((section) => section.pluginId === installedPluginId);
}

/**
 * 区块打开目标。选中会话只在 `session.row`、选中项目成员只在 `project.menu` 上随本次打开送出：
 * 别的槽位即使拿到同名字段也不发送，共享 schema 与 CLI 各自还有一层槽位检查。
 * 已安装插件详情同理：只有 `plugins.detail` 发送 `installedPluginId`，且必须与贡献插件相等。
 * 动作帧与输入始终不含目标。
 */
export function sectionOpenTarget(input: {
  contributionId: string;
  pluginId: string;
  /** 被查看的已安装插件：只在 `plugins.detail` 上发送。 */
  installedPluginId?: string | undefined;
  /** 选中会话：只在 `session.row` 上发送。 */
  sessionId?: string | undefined;
  /** 选中项目成员：只在 `project.menu` 上发送。 */
  memberId?: string | undefined;
  slot: ZCodeNativePluginWorkspaceSectionSlot | undefined;
  workspace: Workspace;
}): ZCodeNativePluginPageTarget {
  const { contributionId, installedPluginId, pluginId, sessionId, memberId, slot, workspace } =
    input;
  return {
    kind: "openSection",
    workspace,
    pluginId,
    contributionId,
    ...(slot ? { slot } : {}),
    ...(slot === "plugins.detail" && installedPluginId ? { installedPluginId } : {}),
    ...(slot === "session.row" && sessionId ? { sessionId } : {}),
    ...(slot === "project.menu" && memberId ? { memberId } : {}),
  };
}
