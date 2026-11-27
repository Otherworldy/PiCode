import {
  PLUGIN_UI_CAPABILITY_PROTOCOL_VERSION,
  type ZCodePluginCapabilityKind,
  type ZCodePluginCapabilityState,
  type ZCodePluginUiCapabilityRequest,
} from "@picode/shared";

function isGrantableState(state: string): boolean {
  return state !== "granted" && state !== "untrusted_source" && state !== "unsupported";
}

export function collectGrantableCapabilities(input: {
  state: ZCodePluginCapabilityState | null;
  supported: boolean;
  localDesktopHost: boolean;
}): {
  kinds: ZCodePluginCapabilityKind[];
  ui: ZCodePluginUiCapabilityRequest[];
} {
  const { state, supported, localDesktopHost } = input;
  if (!supported || !state?.installDigest) return { kinds: [], ui: [] };
  const kinds = state.capabilities
    .filter((entry) => isGrantableState(entry.state))
    .map((entry) => entry.kind);
  const ui =
    localDesktopHost && state.installIdentity
      ? (state.uiCapabilities ?? [])
          .filter((entry) => isGrantableState(entry.state))
          .map((entry) => ({
            id: entry.id,
            ...(entry.pathPrefixes?.length ? { pathPrefixes: [...entry.pathPrefixes] } : {}),
            scope: entry.scope,
            version: entry.version,
          }))
      : [];
  return { kinds, ui };
}

export function buildGrantAllCapabilitiesParams(input: {
  base: { pluginId: string; workspacePath: string; workspaceIdentity?: string; remoteSessionId?: string };
  state: ZCodePluginCapabilityState;
  protocolVersion: number | null;
  localDesktopHost: boolean;
}) {
  const { kinds, ui } = collectGrantableCapabilities({
    localDesktopHost: input.localDesktopHost,
    state: input.state,
    supported: true,
  });
  if (kinds.length === 0 && ui.length === 0) return null;
  if (ui.length > 0 && input.state.installIdentity) {
    return {
      ...input.base,
      ...(kinds.length > 0 ? { capabilities: kinds } : {}),
      expectedInstallDigest: input.state.installDigest,
      expectedInstallIdentity: input.state.installIdentity,
      protocolVersion: PLUGIN_UI_CAPABILITY_PROTOCOL_VERSION,
      uiCapabilities: ui,
    };
  }
  return {
    ...input.base,
    capabilities: kinds,
    expectedInstallDigest: input.state.installDigest,
    ...(input.protocolVersion ? { protocolVersion: input.protocolVersion } : {}),
  };
}
