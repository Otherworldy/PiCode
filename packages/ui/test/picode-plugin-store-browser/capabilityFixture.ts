import {
  ZCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID as official,
  type ZCodePluginInstallReview,
} from "@picode/shared";

/**
 * 插件页夹具的能力状态：安装摘要/实例、kind 级授权与成形状 UI 授权。
 * 与真实宿主一样，UI 能力的 `available` 恒为 false（宿主还没有挂载任何位置），
 * 授权只改变 `state`。
 */
export const installDigest = "a".repeat(64);
export const installIdentity = "c".repeat(64);

export interface UiCapabilityRequest {
  id: string;
  scope: string;
  version: number;
}

export interface GrantedCall {
  pluginId: string;
  capabilities?: string[];
  expectedInstallDigest?: string;
  expectedInstallIdentity?: string;
  protocolVersion?: number;
  uiCapabilities?: UiCapabilityRequest[];
}

const UI_CAPABILITY_PLUGINS = ["local-ask@picode-local", "local-ui@picode-local"];

export function createCapabilityFixture() {
  const granted = new Set<string>();
  const grantedUi = new Map<string, Set<string>>();
  const revokedUi = new Map<string, Set<string>>();

  const needsAsk = (id: string) =>
    id === "local-folder@picode-local" ||
    id === "local-ask@picode-local" ||
    id === "local-ask-fail@picode-local" ||
    id === `official-tool@${official}` ||
    UI_CAPABILITY_PLUGINS.includes(id);

  const uiCapabilityReview = (pluginId: string) =>
    UI_CAPABILITY_PLUGINS.includes(pluginId)
      ? [
          {
            available: false,
            contributionIds: ["panel"],
            id: "session.read",
            required: true,
            scope: "session" as const,
            version: 1,
          },
        ]
      : [];

  const review = (pluginId: string): ZCodePluginInstallReview => ({
    pluginId,
    installDigest,
    capabilities:
      pluginId === "local-ask@picode-local" ? ["ask", "prompt"] : needsAsk(pluginId) ? ["ask"] : [],
    ...(pluginId === "local-ask@picode-local" ? { unsupportedCapabilities: ["prompt"] } : {}),
    ...(uiCapabilityReview(pluginId).length
      ? { uiCapabilities: uiCapabilityReview(pluginId) }
      : {}),
    canAuthorize: true,
  });

  const uiState = (pluginId: string, id: string) =>
    grantedUi.get(pluginId)?.has(id)
      ? "granted"
      : revokedUi.get(pluginId)?.has(id)
        ? "revoked"
        : "pending";

  const capabilityState = (pluginId: string) => ({
    pluginId,
    // kind 与 shaped 代次独立：只有 kind 级授权推进这个 legacy epoch。
    epoch: granted.has(pluginId) ? 1 : 0,
    sourceKind: pluginId.endsWith("@picode-local") ? "local" : "official",
    installDigest,
    installIdentity,
    capabilities: needsAsk(pluginId)
      ? [
          {
            available: true,
            contributionIds: ["ask"],
            kind: "ask",
            required: false,
            requestedVersion: 1,
            state: granted.has(pluginId) ? "granted" : "pending",
          },
        ]
      : [],
    uiCapabilities: uiCapabilityReview(pluginId).map((capability) => ({
      ...capability,
      state: uiState(pluginId, capability.id),
    })),
  });

  /** 与宿主一致：kind 级与成形状授权分开存储，摘要不匹配直接拒绝。 */
  const grant = (params: GrantedCall) => {
    if (params.pluginId === "local-ask-fail@picode-local") {
      throw new Error("Fixture refused the grant");
    }
    if (params.capabilities) {
      if (params.expectedInstallDigest !== installDigest) {
        throw new Error("Grant did not match an installed package");
      }
      granted.add(params.pluginId);
    }
    if (params.uiCapabilities) {
      if (
        params.expectedInstallDigest !== installDigest ||
        params.expectedInstallIdentity !== installIdentity
      ) {
        throw new Error("Grant did not match an installed package");
      }
      const current = grantedUi.get(params.pluginId) ?? new Set<string>();
      for (const capability of params.uiCapabilities) current.add(capability.id);
      grantedUi.set(params.pluginId, current);
      for (const capability of params.uiCapabilities) {
        revokedUi.get(params.pluginId)?.delete(capability.id);
      }
    }
    return {
      capability: { protocolVersion: params.protocolVersion ?? 2, supported: true },
      state: capabilityState(params.pluginId),
      diagnostics: [],
    };
  };

  const revoke = (params: {
    pluginId: string;
    capabilities?: string[];
    uiCapabilityIds?: string[];
    protocolVersion?: number;
  }) => {
    if (params.capabilities) granted.delete(params.pluginId);
    if (params.uiCapabilityIds) {
      const current = grantedUi.get(params.pluginId) ?? new Set<string>();
      const revoked = revokedUi.get(params.pluginId) ?? new Set<string>();
      for (const id of params.uiCapabilityIds) {
        current.delete(id);
        revoked.add(id);
      }
      grantedUi.set(params.pluginId, current);
      revokedUi.set(params.pluginId, revoked);
    }
    return {
      capability: { protocolVersion: params.protocolVersion ?? 2, supported: true },
      state: capabilityState(params.pluginId),
      diagnostics: [],
    };
  };

  return { capabilityState, grant, needsAsk, review, revoke };
}
