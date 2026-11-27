import { useCallback, useEffect, useState } from "react";
import {
  PLUGIN_UI_CAPABILITY_PROTOCOL_VERSION,
  type ZCodePluginCapabilityKind,
  type ZCodePluginCapabilityState,
  type ZCodePluginUiCapabilityRequest,
} from "@picode/shared";
import { Button } from "@/components/ui/button.js";
import { Badge } from "@/components/ui/badge.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";
import {
  capabilityKindDescriptionId,
  capabilityKindLabelId,
} from "@/settings/pluginCapabilityKind.js";
import { CapabilitySummary } from "@/settings/PluginCapabilitySummary.js";
import { PluginUiCapabilityRow } from "@/settings/PluginUiCapabilityRow.js";
import {
  buildGrantAllCapabilitiesParams,
  collectGrantableCapabilities,
} from "@/settings/pluginCapabilityPanelModel.js";
import { usePluginManagementStore } from "@/store/pluginManagementStore.js";

/**
 * 原生能力授权面板：安装、启用、授权、运行可用分别呈现。
 *
 * 授权由宿主根据安装记录、安装树摘要与安装实例写入；确认时附上面板读到的摘要/实例，
 * 防止用户查看详情后、点击授权前包内容或安装实例发生变化。
 * 宿主未实现的能力仍可逐项批准（授权与可用是两个维度），但永远显示为不可用。
 */
export function PluginCapabilityPanel({
  enabled,
  installed,
  pluginId,
  onUiCapabilitiesChanged,
}: {
  enabled?: boolean;
  installed: boolean;
  pluginId: string;
  onUiCapabilitiesChanged?: () => void;
}) {
  const { intl } = useZCodeIntl();
  const pluginService = usePluginManagementStore((state) => state.pluginService);
  const workspacePath = usePluginManagementStore((state) => state.workspacePath);
  const workspaceIdentity = usePluginManagementStore((state) => state.workspaceIdentity);
  const remoteSessionId = usePluginManagementStore((state) => state.remoteSessionId);
  // 成形状授权只能由本机 Desktop Host 提交：其他目标不请求 v2、也不展示授权按钮。
  const localDesktopHost = usePluginManagementStore((state) => state.localDesktopHost);
  const [state, setState] = useState<ZCodePluginCapabilityState | null>(null);
  const [supported, setSupported] = useState(true);
  // 协商后的协议版本：v2 有形状化 UI 授权，v1 只有 kind 级授权。
  const [protocolVersion, setProtocolVersion] = useState<number | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const target = useCallback(
    () => ({
      ...(remoteSessionId ? { remoteSessionId } : {}),
      ...(workspaceIdentity ? { workspaceIdentity } : {}),
      workspacePath: workspacePath ?? "",
    }),
    [remoteSessionId, workspaceIdentity, workspacePath],
  );

  useEffect(() => {
    let cancelled = false;
    if (!pluginService || !workspacePath) return;
    void (async () => {
      try {
        // 本机 Desktop 先按 v2 读取；旧宿主明确不支持 v2 时退回 v1。
        let result = localDesktopHost
          ? await pluginService.getPluginCapabilities({
              ...target(),
              pluginId,
              protocolVersion: PLUGIN_UI_CAPABILITY_PROTOCOL_VERSION,
            })
          : await pluginService.getPluginCapabilities({
              ...target(),
              pluginId,
              protocolVersion: 1,
            });
        if (!result.capability.supported && localDesktopHost) {
          result = await pluginService.getPluginCapabilities({
            ...target(),
            pluginId,
            protocolVersion: 1,
          });
        }
        if (cancelled) return;
        setSupported(result.capability.supported);
        setProtocolVersion(result.capability.supported ? result.capability.protocolVersion : null);
        setState(result.plugins.find((entry) => entry.pluginId === pluginId) ?? null);
      } catch (loadError) {
        if (cancelled) return;
        // 旧 Host 没有能力方法：显示“不支持”，不能假装成没有能力。
        logger.warn("[plugins] capability state unavailable", {
          error: loadError instanceof Error ? loadError.message : String(loadError),
          pluginId,
        });
        setSupported(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [localDesktopHost, pluginId, pluginService, target, workspacePath]);

  const mutate = useCallback(
    async (
      input: { request: ZCodePluginUiCapabilityRequest } | { kind: ZCodePluginCapabilityKind },
      action: "grant" | "revoke",
    ) => {
      if (!pluginService || !workspacePath || (action === "grant" && !state?.installDigest)) {
        return;
      }
      // 成形状授权必须同时带上摘要与安装实例身份；缺任一项就不提交必然被拒的请求。
      if (action === "grant" && "request" in input && !state?.installIdentity) {
        return;
      }
      const busyKey = "kind" in input ? `kind:${input.kind}` : `ui:${input.request.id}`;
      setBusy(busyKey);
      setError(null);
      try {
        const base = { ...target(), pluginId };
        // 授予与撤销的请求形状不能互相借用：协议对两者都是严格 schema。
        const result =
          action === "grant"
            ? await pluginService.grantPluginCapabilities(
                "kind" in input
                  ? {
                      ...base,
                      capabilities: [input.kind],
                      ...(protocolVersion ? { protocolVersion } : {}),
                      ...(state?.installDigest
                        ? { expectedInstallDigest: state.installDigest }
                        : {}),
                    }
                  : {
                      ...base,
                      expectedInstallDigest: state?.installDigest,
                      expectedInstallIdentity: state?.installIdentity,
                      // 授予 UI 能力必须走 v2：v1 没有这层语义。
                      protocolVersion: PLUGIN_UI_CAPABILITY_PROTOCOL_VERSION,
                      uiCapabilities: [input.request],
                    },
              )
            : await pluginService.revokePluginCapabilities(
                "kind" in input
                  ? {
                      ...base,
                      capabilities: [input.kind],
                      ...(protocolVersion ? { protocolVersion } : {}),
                    }
                  : {
                      ...base,
                      protocolVersion: PLUGIN_UI_CAPABILITY_PROTOCOL_VERSION,
                      uiCapabilityIds: [input.request.id],
                    },
              );
        setSupported(result.capability.supported);
        if (result.state) {
          setState(result.state);
          if ("request" in input) onUiCapabilitiesChanged?.();
        }
      } catch (mutateError) {
        setError(mutateError instanceof Error ? mutateError.message : String(mutateError));
      } finally {
        setBusy(null);
      }
    },
    [
      onUiCapabilitiesChanged,
      pluginId,
      pluginService,
      protocolVersion,
      state?.installDigest,
      state?.installIdentity,
      target,
      workspacePath,
    ],
  );

  const uiCapabilities = state?.uiCapabilities ?? [];
  const grantable = collectGrantableCapabilities({ localDesktopHost, state, supported });
  const hasGrantable = grantable.kinds.length > 0 || grantable.ui.length > 0;

  const grantAll = useCallback(async () => {
    if (!pluginService || !workspacePath || !state?.installDigest) return;
    const params = buildGrantAllCapabilitiesParams({
      base: { ...target(), pluginId },
      localDesktopHost,
      protocolVersion,
      state,
    });
    if (!params) return;
    const hasUi = "uiCapabilities" in params && (params.uiCapabilities?.length ?? 0) > 0;
    setBusy("all");
    setError(null);
    try {
      const result = await pluginService.grantPluginCapabilities(params);
      setSupported(result.capability.supported);
      if (result.state) {
        setState(result.state);
        if (hasUi) onUiCapabilitiesChanged?.();
      }
    } catch (mutateError) {
      setError(mutateError instanceof Error ? mutateError.message : String(mutateError));
    } finally {
      setBusy(null);
    }
  }, [
    localDesktopHost,
    onUiCapabilitiesChanged,
    pluginId,
    pluginService,
    protocolVersion,
    state,
    target,
    workspacePath,
  ]);

  if (state && state.capabilities.length === 0 && uiCapabilities.length === 0) return null;

  const grantedCount =
    (state?.capabilities.filter((entry) => entry.state === "granted").length ?? 0) +
    uiCapabilities.filter((entry) => entry.state === "granted").length;
  const totalCount = (state?.capabilities.length ?? 0) + uiCapabilities.length;
  // 只有协商到 v2 的宿主才区分「授权」与「可用」；v1 不编造可用性数字。
  const availableCount =
    protocolVersion === null || protocolVersion < PLUGIN_UI_CAPABILITY_PROTOCOL_VERSION
      ? null
      : (state?.capabilities.filter((entry) => entry.available === true).length ?? 0) +
        uiCapabilities.filter((entry) => entry.available).length;

  return (
    <div className="space-y-2" data-testid="plugin-capability-panel" data-plugin-id={pluginId}>
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="text-ui-xs font-medium text-foreground">
            {intl.formatMessage({ id: "settings.plugins.capability.title" })}
          </span>
          {state ? (
            <span className="text-ui-xs text-foreground-subtle">
              {intl.formatMessage(
                { id: "settings.plugins.capability.epoch" },
                { epoch: state.epoch },
              )}
            </span>
          ) : null}
        </div>
        {hasGrantable ? (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            data-testid="plugin-capability-grant-all"
            disabled={busy !== null}
            onClick={() => void grantAll()}
          >
            {busy === "all"
              ? intl.formatMessage({ id: "settings.plugins.capability.working" })
              : intl.formatMessage({ id: "settings.plugins.capability.grantAll" })}
          </Button>
        ) : null}
      </div>
      <CapabilitySummary
        available={availableCount}
        enabled={enabled}
        granted={grantedCount}
        installed={installed}
        total={totalCount}
      />
      <p className="text-ui-sm text-foreground-subtle">
        {intl.formatMessage({ id: "settings.plugins.capability.description" })}
      </p>
      {!supported ? (
        <p className="text-ui-sm text-warning" data-testid="plugin-capability-unsupported">
          {intl.formatMessage({ id: "settings.plugins.capability.unsupportedHint" })}
        </p>
      ) : null}
      {!localDesktopHost ? (
        <p
          className="text-ui-sm text-foreground-subtle"
          data-testid="plugin-capability-local-host-only"
        >
          {intl.formatMessage({ id: "settings.plugins.capability.localHostOnly" })}
        </p>
      ) : null}
      {error ? (
        <p className="break-all text-ui-sm text-warning" data-testid="plugin-capability-error">
          {error}
        </p>
      ) : null}
      <ul className="space-y-2">
        {(state?.capabilities ?? []).map((entry) => {
          const granted = entry.state === "granted";
          const needsConfirmation = entry.state === "stale_digest" || entry.state === "pending";
          const eligibilityBlocked = entry.state === "untrusted_source";
          const stateLabelId =
            entry.state === "granted"
              ? "settings.plugins.capability.state.granted"
              : entry.state === "stale_digest"
                ? "settings.plugins.capability.state.stale"
                : entry.state === "untrusted_source"
                  ? "settings.plugins.capability.state.untrusted"
                  : entry.state === "unsupported"
                    ? "settings.plugins.capability.state.unsupported"
                    : "settings.plugins.capability.state.pending";
          return (
            <li
              key={entry.kind}
              data-testid={`plugin-capability-${entry.kind}`}
              data-capability-kind={entry.kind}
              data-state={entry.state}
              className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface px-3 py-2"
            >
              <div className="min-w-0 space-y-1">
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <span className="text-ui-base text-foreground">
                    {intl.formatMessage({ id: capabilityKindLabelId(entry.kind) })}
                  </span>
                  <Badge variant={granted ? "secondary" : "outline"} className="rounded-md">
                    {intl.formatMessage({ id: stateLabelId })}
                  </Badge>
                  {/* 授权与可用分开：这里只说宿主现在能不能真的运行它。 */}
                  {entry.available === undefined ? null : (
                    <span
                      className="text-ui-xs text-foreground-subtle"
                      data-testid={`plugin-capability-availability-${entry.kind}`}
                      data-available={entry.available}
                    >
                      {intl.formatMessage({
                        id: entry.available
                          ? "settings.plugins.capability.availability.available"
                          : "settings.plugins.capability.availability.unavailable",
                      })}
                    </span>
                  )}
                </div>
                {/* 能力名称不足以说明插件能做什么，详情同样给出人读描述。 */}
                <p
                  data-testid={`plugin-capability-description-${entry.kind}`}
                  className="text-ui-xs text-foreground-subtle"
                >
                  {intl.formatMessage({ id: capabilityKindDescriptionId(entry.kind) })}
                </p>
                {eligibilityBlocked ? (
                  <p className="text-ui-xs text-foreground-subtle">
                    {intl.formatMessage({ id: "settings.plugins.capability.untrustedHint" })}
                  </p>
                ) : null}
              </div>
              {supported && !eligibilityBlocked && entry.state !== "unsupported" ? (
                <Button
                  type="button"
                  variant={granted ? "outline" : "secondary"}
                  size="sm"
                  data-testid={`plugin-capability-${granted ? "revoke" : "grant"}-${entry.kind}`}
                  disabled={
                    busy !== null || (!granted && (!needsConfirmation || !state?.installDigest))
                  }
                  onClick={() => void mutate({ kind: entry.kind }, granted ? "revoke" : "grant")}
                >
                  {busy === `kind:${entry.kind}`
                    ? intl.formatMessage({ id: "settings.plugins.capability.working" })
                    : intl.formatMessage({
                        id: granted
                          ? "settings.plugins.capability.revoke"
                          : "settings.plugins.capability.grant",
                      })}
                </Button>
              ) : null}
            </li>
          );
        })}
      </ul>
      {uiCapabilities.length > 0 ? (
        <div className="space-y-2" data-testid="plugin-ui-capabilities">
          <span className="text-ui-xs font-medium text-foreground">
            {intl.formatMessage({ id: "settings.plugins.uiCapability.title" })}
          </span>
          <ul className="space-y-2">
            {uiCapabilities.map((entry) => (
              <PluginUiCapabilityRow
                busy={busy}
                canGrant={
                  supported && Boolean(state?.installDigest) && Boolean(state?.installIdentity)
                }
                entry={entry}
                key={entry.id}
                onMutate={(action) =>
                  void mutate(
                    {
                      request: {
                        id: entry.id,
                        ...(entry.pathPrefixes?.length
                          ? { pathPrefixes: [...entry.pathPrefixes] }
                          : {}),
                        scope: entry.scope,
                        version: entry.version,
                      },
                    },
                    action,
                  )
                }
              />
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
