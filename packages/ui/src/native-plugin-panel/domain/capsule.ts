import { getPluginUiSlot } from "@picode/plugin-sdk";
import {
  NATIVE_PLUGIN_CAPSULE_SECTION_LIMIT,
  type NativePluginCapsuleRef,
  type NativePluginCapsuleSlot,
  type NativePluginPanelRef,
} from "../contract.js";

/**
 * 会话状态胶囊的贡献投影。
 *
 * 胶囊入口与正文只认 Host 回报为该扩展点的贡献：`session.panel` 是侧栏详情面板，
 * 不能被复用成胶囊内容，所以没有 `slot` 的列举结果一律不投影（fail closed）。
 * 这里只做纯过滤与稳定排序，不发请求、不持有授权或开合状态。
 */

/**
 * 客户端是否已装配该胶囊扩展点。目录的 `supported` 是唯一可用性声明：协议与 Host 已能
 * 按 slot 列举与打开，但真实 ZIP 与配对手机的实机验收完成前它仍保持 `false`，
 * 客户端因此不列举、不渲染，也不把 `session.panel` 错挂进胶囊。
 */
export function isNativePluginCapsuleSlotSupported(slot: NativePluginCapsuleSlot): boolean {
  return getPluginUiSlot(slot)?.supported === true;
}

/** 本端入口标识与请求身份都用这一份键：只含插件与贡献，不含授权或代次。 */
export function buildNativePluginCapsuleEntryId(ref: {
  pluginId: string;
  contributionId: string;
}): string {
  return `native-plugin-capsule:${ref.pluginId}/${ref.contributionId}`;
}

/** 展开时要打开的正文目标：插件沿用入口，贡献换成本次入口声明的正文 ID。 */
export interface NativePluginCapsuleBodyRef {
  pluginId: string;
  contributionId: string;
}

/**
 * 从选中的胶囊入口解出正文目标（见 docs/specs/picode-native-plugin-session-capsule.md）。
 *
 * 贡献 ID 在插件内唯一，入口与正文是两条贡献：正文只能用列举回执里的 `bodyContributionId`，
 * 不能把入口自己的 ID 当成正文目标（否则 Host 按 `session.capsule.body` 永远解析不到）。
 * 缺字段、空白、不是入口扩展点或指向自己的引用一律返回 `null`：正文不挂载、不发请求。
 */
export function resolveNativePluginCapsuleBodyRef(
  entry: NativePluginCapsuleRef | null | undefined,
): NativePluginCapsuleBodyRef | null {
  if (!entry || entry.slot !== "session.capsule.entry") return null;
  const contributionId = entry.bodyContributionId?.trim() ?? "";
  if (!contributionId || contributionId === entry.contributionId) return null;
  return { contributionId, pluginId: entry.pluginId };
}

/**
 * 取出某个胶囊扩展点的贡献：同一贡献只出现一次，按插件与贡献排序，
 * 因此多插件共存时的顺序与列举/装配顺序无关。
 */
export function projectNativePluginCapsuleRefs(input: {
  panels: readonly NativePluginPanelRef[];
  slot: NativePluginCapsuleSlot;
}): NativePluginCapsuleRef[] {
  const seen = new Set<string>();
  const refs: NativePluginCapsuleRef[] = [];
  for (const panel of input.panels) {
    if (panel.slot !== input.slot) continue;
    const id = buildNativePluginCapsuleEntryId(panel);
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

/**
 * 胶囊展开后自动显示的独立区块：每条 `session.capsule.section` 贡献一个区块。
 *
 * 不需要用户选中入口，也不参与入口到正文的绑定校验；因为每个区块都会自己开一份快照，
 * 这里按确定性顺序截到 `NATIVE_PLUGIN_CAPSULE_SECTION_LIMIT` 条，不把一次展开变成
 * 无界的实例预算。上限还低于共享 runner 实例预算，差额留给用户显式打开的入口→正文。
 */
export function projectNativePluginCapsuleSections(
  panels: readonly NativePluginPanelRef[],
): NativePluginCapsuleRef[] {
  return projectNativePluginCapsuleRefs({ panels, slot: "session.capsule.section" }).slice(
    0,
    NATIVE_PLUGIN_CAPSULE_SECTION_LIMIT,
  );
}
