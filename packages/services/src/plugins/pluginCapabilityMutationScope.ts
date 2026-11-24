// 原生能力授权的管理边界：成形状（v2）授权只能由本机 Desktop Host 提交。
//
// 手机远控复用同一个桌面 Host 的 service port（只换 clientMode），独立 Web Host 与
// Desktop 远端走非 desktop-local authority。两处都只屏蔽成形状载荷：legacy kind 级
// 授权、安装与配置管理保持原语义，避免把「新能力不可用」升级成「插件页面不能用」。

import type { IPluginManagementService } from "./pluginManagement.js";

/** 拒绝成形状授权时的错误文案；UI 与测试按同一句判断，不靠错误码猜。 */
export const SHAPED_CAPABILITY_LOCAL_ONLY_MESSAGE =
  "Shaped native capability grants are only available on the local Desktop Host";

/**
 * 附件是不是本机桌面连接。手机远控复用本机 Host 的 service port，但 clientMode 是
 * `web-remote-replayable`；Desktop 远端的 attachment scope 是 remote。两者都不是本机桌面。
 */
export function isLocalDesktopAttachment(input: {
  attachmentScopeKind: "local" | "remote";
  clientMode: "desktop-continuous" | "web-remote-replayable";
}): boolean {
  return input.attachmentScopeKind === "local" && input.clientMode === "desktop-continuous";
}

/** 一次管理写是否携带成形状（能力 ID）载荷。 */
export function isShapedCapabilityMutation(params: {
  uiCapabilities?: readonly unknown[] | undefined;
  uiCapabilityIds?: readonly unknown[] | undefined;
}): boolean {
  if ((params.uiCapabilities?.length ?? 0) > 0) return true;
  // `uiCapabilityIds` 出现即为成形状撤销：空数组同样是显式清空形状，不走 kind 语义。
  return params.uiCapabilityIds !== undefined;
}

/**
 * 非本机桌面附件提交成形状授权时直接拒绝。
 * 授权写入只有一份权威，越权只能在服务端拦住，不能靠界面隐藏按钮。
 */
export function assertShapedCapabilityMutationAllowed(input: {
  localHost: boolean;
  params: {
    uiCapabilities?: readonly unknown[] | undefined;
    uiCapabilityIds?: readonly unknown[] | undefined;
  };
}): void {
  if (input.localHost) return;
  if (!isShapedCapabilityMutation(input.params)) return;
  throw new Error(SHAPED_CAPABILITY_LOCAL_ONLY_MESSAGE);
}

/**
 * 把成形状授权守卫装到插件管理服务上。node.ts（独立 Web / Desktop 远端）与
 * desktop host（手机附件）共用这一份，避免两处内联实现漂移；测试直接验证
 * 包装后的实际管理调用被拒绝，而不是只测纯函数。
 */
export function guardPluginManagementShapedMutations<
  T extends Pick<IPluginManagementService, "grantPluginCapabilities" | "revokePluginCapabilities">,
>(service: T, options: { localHost: boolean }): T {
  if (options.localHost) return service;
  return {
    ...service,
    async grantPluginCapabilities(params) {
      assertShapedCapabilityMutationAllowed({ localHost: false, params });
      return service.grantPluginCapabilities(params);
    },
    async revokePluginCapabilities(params) {
      assertShapedCapabilityMutationAllowed({ localHost: false, params });
      return service.revokePluginCapabilities(params);
    },
  };
}
