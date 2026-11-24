import { useZCodeIntl } from "@/i18n/IntlProvider.js";

/**
 * 安装、启用、授权、运行可用四个维度并列展示。
 * 授权不等于可用：宿主未实现的补充能力可以被批准，但不会计入可用数量。
 */
export function CapabilitySummary({
  available,
  enabled,
  granted,
  installed,
  total,
}: {
  /** null 表示宿主协议太旧，无法区分授权与可用。 */
  available: number | null;
  enabled?: boolean;
  granted: number;
  installed: boolean;
  total: number;
}) {
  const { intl } = useZCodeIntl();
  const rows = [
    {
      id: "installed",
      label: "settings.plugins.capability.summary.installed",
      value: installed ? "installed" : "missing",
      text: intl.formatMessage({
        id: installed
          ? "settings.plugins.capability.summary.installed.yes"
          : "settings.plugins.capability.summary.installed.no",
      }),
    },
    {
      id: "enabled",
      label: "settings.plugins.capability.summary.enabled",
      value: enabled === false ? "disabled" : enabled ? "enabled" : "unknown",
      text: intl.formatMessage({
        id:
          enabled === false
            ? "settings.plugins.capability.summary.enabled.no"
            : "settings.plugins.capability.summary.enabled.yes",
      }),
    },
    {
      id: "granted",
      label: "settings.plugins.capability.summary.granted",
      value: String(granted),
      text: intl.formatMessage(
        { id: "settings.plugins.capability.summary.granted.value" },
        { granted, total },
      ),
    },
    {
      id: "available",
      label: "settings.plugins.capability.summary.available",
      value: available === null ? "unknown" : String(available),
      text:
        available === null
          ? intl.formatMessage({ id: "settings.plugins.capability.summary.unknown" })
          : intl.formatMessage(
              { id: "settings.plugins.capability.summary.available.value" },
              { available, total },
            ),
    },
  ];
  return (
    <dl
      className="grid grid-cols-2 gap-x-3 gap-y-1 rounded-lg border border-border bg-surface px-3 py-2"
      data-testid="plugin-capability-summary"
    >
      {rows.map((row) => (
        <div className="flex min-w-0 items-center justify-between gap-2" key={row.id}>
          <dt className="text-ui-xs text-foreground-subtle">
            {intl.formatMessage({ id: row.label })}
          </dt>
          <dd
            className="text-ui-xs text-foreground"
            data-testid={`plugin-capability-summary-${row.id}`}
            data-value={row.value}
          >
            {row.text}
          </dd>
        </div>
      ))}
    </dl>
  );
}
