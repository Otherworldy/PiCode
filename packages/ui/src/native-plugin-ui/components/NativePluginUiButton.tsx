import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { Button } from "@/components/ui/button.js";
import type { NativePluginUiActionAvailability } from "../contract.js";
import { isTrustedGesture } from "../domain/gesture.js";
import type { NativePluginUiRuntime } from "./nativePluginUiRuntime.js";

/** 不可触发时的宿主本地化原因键；两种原因都要可见，不只靠禁用态表达。 */
export function blockedActionMessageId(
  availability: NativePluginUiActionAvailability,
): string | null {
  if (availability.available) return null;
  return availability.reason === "pending"
    ? "pluginUi.native.blocked.pending"
    : "pluginUi.native.blocked.notAuthorized";
}

export function NativePluginUiButton({
  action,
  runtime,
  title,
}: {
  action: string;
  runtime: NativePluginUiRuntime;
  title: string;
}) {
  const { intl } = useZCodeIntl();
  const availability = runtime.resolve(action);
  const blockedMessageId = blockedActionMessageId(availability);
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <Button
        disabled={!availability.available}
        onClick={(event) => {
          // 只有真实点击（`nativeEvent.isTrusted`）才发起调用。
          runtime.invoke(action, { trusted: isTrustedGesture(event) });
        }}
        size="sm"
        type="button"
        variant="outline"
      >
        {title}
      </Button>
      {blockedMessageId ? (
        <span
          className="text-ui-xs text-foreground-subtlest"
          data-testid="native-plugin-ui-button-blocked"
        >
          {intl.formatMessage({ id: blockedMessageId })}
        </span>
      ) : null}
    </div>
  );
}
