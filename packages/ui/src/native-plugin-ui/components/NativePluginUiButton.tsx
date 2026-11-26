import type { PluginUiScalar } from "@picode/plugin-sdk";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { Button } from "@/components/ui/button.js";
import { cn } from "@/components/lib/utils.js";
import type {
  NativePluginUiActionAvailability,
  NativePluginUiButtonSize,
  NativePluginUiButtonTone,
  NativePluginUiIconName,
} from "../contract.js";
import { isTrustedGesture } from "../domain/gesture.js";
import { PluginUiIcon } from "./PluginUiIcon.js";
import type { NativePluginUiRuntime } from "./nativePluginUiRuntime.js";

const BUTTON_VARIANT: Record<
  NativePluginUiButtonTone,
  "outline" | "default" | "destructive" | "ghost"
> = {
  default: "outline",
  primary: "default",
  destructive: "destructive",
  ghost: "ghost",
};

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
  active,
  disabled,
  icon,
  openSurface,
  params,
  runtime,
  size = "sm",
  title,
  tone = "default",
}: {
  action: string;
  active?: boolean;
  disabled?: boolean;
  icon?: NativePluginUiIconName;
  openSurface?: { surfaceId: string; params?: Record<string, PluginUiScalar> };
  params?: Record<string, PluginUiScalar>;
  runtime: NativePluginUiRuntime;
  size?: NativePluginUiButtonSize;
  title: string;
  tone?: NativePluginUiButtonTone;
}) {
  const { intl } = useZCodeIntl();
  const availability = runtime.resolve(action);
  const blockedMessageId = blockedActionMessageId(availability);
  const isOpenOnly = Boolean(openSurface && !availability.available && runtime.openSurface);
  const isDisabled = disabled === true || (!availability.available && !isOpenOnly);

  const buttonNode = (
    <Button
      aria-pressed={active !== undefined ? active : undefined}
      className={cn(
        size === "xs" && "h-6 shrink-0 px-1.5 text-ui-base",
        size === "xs" && tone === "ghost" && active === undefined && "text-foreground",
        active === true &&
          (tone === "ghost"
            ? "border-border/80 bg-selected font-medium text-foreground hover:bg-selected hover:text-foreground"
            : "bg-selected font-medium text-foreground ring-1 ring-border"),
        active === false &&
          tone === "ghost" &&
          "text-foreground-subtle hover:bg-hover hover:text-foreground",
      )}
      data-active={active ? "true" : undefined}
      disabled={isDisabled}
      onClick={(event) => {
        event.stopPropagation();
        if (!isTrustedGesture(event)) return;
        if (availability.available) {
          runtime.invoke(action, { trusted: true, ...(params ? { input: params } : {}) });
        }
        if (openSurface && runtime.openSurface) {
          runtime.openSurface(openSurface.surfaceId, openSurface.params);
        }
      }}
      onKeyDown={(event) => {
        event.stopPropagation();
      }}
      size="sm"
      type="button"
      variant={BUTTON_VARIANT[tone]}
    >
      {icon ? <PluginUiIcon className={icon === "stop" ? "size-3" : "size-3.5"} name={icon} /> : null}
      {title}
    </Button>
  );

  if (!blockedMessageId || isOpenOnly) {
    return buttonNode;
  }

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      {buttonNode}
      <span
        className="text-ui-xs text-foreground-subtlest"
        data-testid="native-plugin-ui-button-blocked"
      >
        {intl.formatMessage({ id: blockedMessageId })}
      </span>
    </div>
  );
}
