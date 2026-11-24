import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import type { NativePluginUiInteraction } from "../domain/interactionState.js";

/**
 * 在途与失败播报。失败只展示宿主本地化文案和稳定错误码，
 * 渲染器不提供自动重试，也不把错误改写成领域结果。
 */
export function NativePluginUiInteractionStatus({
  interaction,
}: {
  interaction: NativePluginUiInteraction;
}) {
  const { intl } = useZCodeIntl();
  if (interaction.phase === "pending") {
    return (
      <p className="text-ui-sm text-foreground-subtle" role="status">
        {intl.formatMessage({ id: "pluginUi.native.pending" })}
      </p>
    );
  }
  if (interaction.phase === "idle") return null;
  return (
    <div
      className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-2 py-1.5 text-ui-sm text-destructive"
      role="alert"
    >
      <span>
        {intl.formatMessage({
          id:
            interaction.status === "rejected"
              ? "pluginUi.native.rejected"
              : "pluginUi.native.failed",
        })}
      </span>
      {interaction.code ? (
        <code className="font-mono text-ui-xs" data-testid="native-plugin-ui-error-code">
          {interaction.code}
        </code>
      ) : null}
    </div>
  );
}
