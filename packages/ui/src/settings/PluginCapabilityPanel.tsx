import { useCallback, useEffect, useState } from "react";
import type { ZCodePluginCapabilityKind, ZCodePluginCapabilityState } from "@picode/shared";
import { Button } from "@/components/ui/button.js";
import { Badge } from "@/components/ui/badge.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";
import {
  capabilityKindDescriptionId,
  capabilityKindLabelId,
} from "@/settings/pluginCapabilityKind.js";
import { usePluginManagementStore } from "@/store/pluginManagementStore.js";

/**
 * 原生能力授权面板。
 * 授权由宿主根据安装记录与安装树摘要写入。确认时附上面板读到的摘要，
 * 防止用户查看详情后、点击授权前包内容发生变化。
 */
export function PluginCapabilityPanel({ pluginId }: { pluginId: string }) {
  const { intl } = useZCodeIntl();
  const pluginService = usePluginManagementStore((state) => state.pluginService);
  const workspacePath = usePluginManagementStore((state) => state.workspacePath);
  const workspaceIdentity = usePluginManagementStore((state) => state.workspaceIdentity);
  const remoteSessionId = usePluginManagementStore((state) => state.remoteSessionId);
  const [state, setState] = useState<ZCodePluginCapabilityState | null>(null);
  const [supported, setSupported] = useState(true);
  const [busyKind, setBusyKind] = useState<ZCodePluginCapabilityKind | null>(null);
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
        const result = await pluginService.getPluginCapabilities({
          ...target(),
          pluginId,
        });
        if (cancelled) return;
        setSupported(result.capability.supported);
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
  }, [pluginId, pluginService, target, workspacePath]);

  const mutate = useCallback(
    async (kind: ZCodePluginCapabilityKind, action: "grant" | "revoke") => {
      if (!pluginService || !workspacePath || (action === "grant" && !state?.installDigest)) {
        return;
      }
      setBusyKind(kind);
      setError(null);
      try {
        const params = {
          ...target(),
          capabilities: [kind],
          pluginId,
        };
        const result =
          action === "grant"
            ? await pluginService.grantPluginCapabilities({
                ...params,
                expectedInstallDigest: state?.installDigest,
              })
            : await pluginService.revokePluginCapabilities(params);
        setSupported(result.capability.supported);
        if (result.state) setState(result.state);
      } catch (mutateError) {
        setError(mutateError instanceof Error ? mutateError.message : String(mutateError));
      } finally {
        setBusyKind(null);
      }
    },
    [pluginId, pluginService, state?.installDigest, target, workspacePath],
  );

  if (state && state.capabilities.length === 0) return null;

  return (
    <div className="space-y-2" data-testid="plugin-capability-panel">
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
      <p className="text-ui-sm text-foreground-subtle">
        {intl.formatMessage({ id: "settings.plugins.capability.description" })}
      </p>
      {!supported ? (
        <p className="text-ui-sm text-warning" data-testid="plugin-capability-unsupported">
          {intl.formatMessage({ id: "settings.plugins.capability.unsupportedHint" })}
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
                    busyKind !== null || (!granted && (!needsConfirmation || !state?.installDigest))
                  }
                  onClick={() => void mutate(entry.kind, granted ? "revoke" : "grant")}
                >
                  {busyKind === entry.kind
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
    </div>
  );
}
