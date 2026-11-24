import { getPluginUiSlot } from "@picode/plugin-sdk";
import type { ZCodeNativePluginPanelSlot } from "@picode/shared";
import type { NativePluginPanelRef } from "../contract.js";

/**
 * 会话级挂载点的扩展点投影
 * （见 docs/specs/picode-native-plugin-session-header-composer.md 与
 * docs/specs/picode-native-plugin-session-message-actions.md）。
 *
 * 与胶囊一样只认 Host 回报的扩展点：`session.panel` 是侧栏详情面板，不能被复用成页头、
 * 工具条、消息操作或工具附页入口，所以没有 `slot` 或 slot 不符的列举结果一律不投影
 * （fail closed）。这里只做纯过滤与稳定排序，不发请求、不持有授权或开合状态。
 */

/**
 * 会话级挂载点共用的扩展点 ID：与 SDK 目录、共享协议白名单一致。
 *
 * 页头与输入工具栏是入口组；消息操作栏挂在每条真实消息的操作行里，打开时另外冻结手势那一刻的
 * `messageId`（见 docs/specs/picode-native-plugin-session-message-actions.md）；工具附页挂在
 * 真实工具行里，打开时冻结同一时刻的 `messageId` 与 `toolCallId`
 * （见 docs/specs/picode-native-plugin-session-tool-detail.md）。
 */
export const NATIVE_PLUGIN_SESSION_MOUNT_SLOTS = [
  "session.header",
  "session.composer.toolbar",
  "session.message.actions",
  "session.tool.detail",
] as const satisfies readonly ZCodeNativePluginPanelSlot[];
export type NativePluginSessionMountSlot = (typeof NATIVE_PLUGIN_SESSION_MOUNT_SLOTS)[number];

/** 已确认属于某个挂载点的贡献：`slot` 只来自 Host 回报，不由客户端推断。 */
export interface NativePluginSessionMountRef extends NativePluginPanelRef {
  slot: NativePluginSessionMountSlot;
}

/**
 * 客户端是否已装配该挂载点。目录的 `supported` 是唯一可用性声明：真实 Electron 与配对 Web
 * 的 ZIP 安装验收完成前它保持 `false`，客户端因此不列举、不渲染，也不发请求。
 */
export function isNativePluginSessionMountSupported(slot: NativePluginSessionMountSlot): boolean {
  return getPluginUiSlot(slot)?.supported === true;
}

/** 本端入口标识与 React key 都用这一份键：只含插件与贡献，不含授权或代次。 */
export function buildNativePluginSessionMountEntryId(ref: {
  pluginId: string;
  contributionId: string;
}): string {
  return `native-plugin-session-slot:${ref.pluginId}/${ref.contributionId}`;
}

/**
 * 取出某个挂载点的贡献：只保留 Host 回报为该扩展点的项，同一贡献只出现一次，
 * 按插件与贡献排序，因此多插件共存时的顺序与列举/装配顺序无关。
 */
export function projectNativePluginSessionMountRefs(input: {
  panels: readonly NativePluginPanelRef[];
  slot: NativePluginSessionMountSlot;
}): NativePluginSessionMountRef[] {
  const seen = new Set<string>();
  const refs: NativePluginSessionMountRef[] = [];
  for (const panel of input.panels) {
    if (panel.slot !== input.slot) continue;
    const id = buildNativePluginSessionMountEntryId(panel);
    if (seen.has(id)) continue;
    seen.add(id);
    refs.push({ ...panel, slot: input.slot });
  }
  return refs.toSorted(
    (left, right) =>
      left.pluginId.localeCompare(right.pluginId) ||
      left.contributionId.localeCompare(right.contributionId),
  );
}
