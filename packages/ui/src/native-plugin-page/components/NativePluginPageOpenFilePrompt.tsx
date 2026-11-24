import { ExternalLink } from "lucide-react";
import type { MouseEvent } from "react";
import { Button } from "@/components/ui/button.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";

export function NativePluginPageOpenFilePrompt({ busy, displayName, onConfirm, onDismiss }: {
  busy: boolean;
  displayName: string;
  onConfirm(event: MouseEvent<HTMLButtonElement>): void;
  onDismiss(): void;
}) {
  const { intl } = useZCodeIntl();
  return (
    <div
      aria-live="polite"
      className="absolute inset-x-2 top-2 z-10 flex flex-wrap items-center gap-2 rounded-md border border-border bg-background px-2 py-1.5 text-ui-sm [app-region:no-drag]"
      data-testid="native-plugin-page-open-file"
      role="group"
    >
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        {intl.formatMessage({ id: "nativePluginPage.openFile.prompt" })}{" "}
        <bdi>{displayName}</bdi>
      </span>
      <Button data-testid="native-plugin-page-open-file-cancel" disabled={busy} onClick={onDismiss} size="sm" type="button" variant="ghost">
        {intl.formatMessage({ id: "nativePluginPage.selectFile.cancel" })}
      </Button>
      <Button data-testid="native-plugin-page-open-file-confirm" disabled={busy} onClick={onConfirm} size="sm" type="button">
        <ExternalLink aria-hidden />
        {intl.formatMessage({ id: "nativePluginPage.openFile.confirm" })}
      </Button>
    </div>
  );
}
