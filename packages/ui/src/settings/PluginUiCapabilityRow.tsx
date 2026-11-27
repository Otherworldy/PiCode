import type { ZCodePluginUiCapabilityEntry } from "@picode/shared";
import { Button } from "@/components/ui/button.js";
import { Badge } from "@/components/ui/badge.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import {
  uiCapabilityDescriptionId,
  uiCapabilityLabelId,
  uiCapabilityScopeLabelId,
  uiCapabilityStateLabelId,
} from "@/settings/pluginCapabilityKind.js";

/**
 * 一条成形状 UI 能力：能力 ID、契约版本、作用域、授权状态与运行可用性分开显示。
 * `available=false` 的能力可以逐项批准，但永远标明「尚未可用」。
 */
export function PluginUiCapabilityRow({
  busy,
  canGrant,
  entry,
  onMutate,
}: {
  busy: string | null;
  canGrant: boolean;
  entry: ZCodePluginUiCapabilityEntry;
  onMutate: (action: "grant" | "revoke") => void;
}) {
  const { intl } = useZCodeIntl();
  const granted = entry.state === "granted";
  const blocked = entry.state === "untrusted_source" || entry.state === "unsupported";
  return (
    <li
      className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface px-3 py-2"
      data-available={entry.available}
      data-capability-id={entry.id}
      data-scope={entry.scope}
      data-state={entry.state}
      data-testid={`plugin-ui-capability-${entry.id}`}
    >
      <div className="min-w-0 space-y-1">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="text-ui-base text-foreground">
            {intl.formatMessage({ id: uiCapabilityLabelId(entry.id) })}
          </span>
          <Badge
            className="rounded-md"
            data-state={entry.state}
            data-testid={`plugin-ui-capability-state-${entry.id}`}
            variant={granted ? "secondary" : "outline"}
          >
            {intl.formatMessage({ id: uiCapabilityStateLabelId(entry.state) })}
          </Badge>
          <span
            className="text-ui-xs text-foreground-subtle"
            data-available={entry.available}
            data-testid={`plugin-ui-capability-availability-${entry.id}`}
          >
            {intl.formatMessage({
              id: entry.available
                ? "settings.plugins.capability.availability.available"
                : "settings.plugins.capability.availability.unavailable",
            })}
          </span>
          <span className="text-ui-xs text-foreground-subtle">
            {intl.formatMessage(
              { id: "settings.plugins.uiCapability.contract" },
              { version: entry.version },
            )}{" "}
            · {intl.formatMessage({ id: uiCapabilityScopeLabelId(entry.scope) })}
          </span>
        </div>
        <p
          className="text-ui-xs text-foreground-subtle"
          data-testid={`plugin-ui-capability-description-${entry.id}`}
        >
          {intl.formatMessage({ id: uiCapabilityDescriptionId(entry.id) })}
        </p>
        {entry.pathPrefixes?.length ? (
          <p
            className="text-ui-xs text-foreground-subtle"
            data-testid={`plugin-ui-capability-path-prefixes-${entry.id}`}
          >
            {intl.formatMessage(
              { id: "settings.plugins.uiCapability.pathPrefixes" },
              { paths: entry.pathPrefixes.join(", ") },
            )}
          </p>
        ) : null}
      </div>
      {canGrant && !blocked ? (
        <Button
          type="button"
          variant={granted ? "outline" : "secondary"}
          size="sm"
          data-testid={`plugin-capability-${granted ? "revoke" : "grant"}-${entry.id}`}
          disabled={busy !== null}
          onClick={() => onMutate(granted ? "revoke" : "grant")}
        >
          {busy === `ui:${entry.id}`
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
}
