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

/**
 * 成形状 UI 能力的展示文案 id。ID 来自公开目录（`session.read` 等），
 * 目录外的 ID 直接回落成 ID 本身（IntlProvider 缺 key 时返回 id），不伪造名称。
 */
export function uiCapabilityLabelId(id: string): string {
  return `settings.plugins.uiCapability.${id}`;
}

export function uiCapabilityDescriptionId(id: string): string {
  return `settings.plugins.uiCapability.${id}.description`;
}

/** 作用域标签：应用、工作区、会话、用户选中的资源。 */
export function uiCapabilityScopeLabelId(scope: string): string {
  return `settings.plugins.uiCapability.scope.${scope}`;
}

/** UI 能力授权状态标签。`available` 是另一个维度，不复用这组文案。 */
export function uiCapabilityStateLabelId(state: string): string {
  return `settings.plugins.uiCapability.state.${state}`;
}
