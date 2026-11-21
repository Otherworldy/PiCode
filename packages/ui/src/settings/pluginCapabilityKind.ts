import type { ZCodePluginCapabilityKind } from "@picode/shared";

/**
 * 宿主能力的展示文案 id：名称给短标签，描述解释这项能力让插件做什么。
 * 安装确认框与详情面板共用同一组 id，避免两处对同一能力给出不同承诺。
 */
export function capabilityKindLabelId(kind: ZCodePluginCapabilityKind): string {
  return `settings.plugins.capability.kind.${kind}`;
}

export function capabilityKindDescriptionId(kind: ZCodePluginCapabilityKind): string {
  return `settings.plugins.capability.kind.${kind}.description`;
}