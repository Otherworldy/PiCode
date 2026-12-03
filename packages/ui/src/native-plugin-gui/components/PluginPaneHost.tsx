import { resolveLocalizedText } from "@picode/shared";
import { X } from "lucide-react";
import { useEffect, useState } from "react";
import { cn } from "@/components/lib/utils.js";
import { Button } from "@/components/ui/button.js";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import type { PluginGuiFrozenContext, PluginGuiOpenSurfaceRequest } from "../contract.js";
import {
  isNarrowPluginViewport,
  PLUGIN_GUI_NARROW_BREAKPOINT_PX,
} from "../domain/filterContributions.js";
import { resolvePluginContributionTitle } from "../domain/localizeContribution.js";
import { useOptionalPluginGuiDirectory } from "../store/PluginGuiDirectoryStore.js";
import { PluginSurfaceBody } from "./PluginSurfaceBody.js";

export interface PluginPaneHostProps {
  pluginId: string;
  surfaceId: string;
  sessionId?: string;
  frozenContext?: PluginGuiFrozenContext;
  confirmation?: PluginGuiOpenSurfaceRequest["confirmation"];
  /** `dialog` 使用宿主居中弹窗；`auto` 在窄屏将侧/底栏标签映射为 Sheet。 */
  presentation?: "embedded" | "sheet" | "dialog" | "auto";
  title?: string;
  titleI18n?: Record<string, string>;
  onClose?: () => void;
  className?: string;
}

function isPanelLogView(view: unknown): boolean {
  if (!view || typeof view !== "object" || Array.isArray(view)) return false;
  const record = view as { type?: unknown; presentation?: unknown; children?: unknown };
  if (record.type === "log") return record.presentation === "panel";
  if ((record.type === "row" || record.type === "column") && Array.isArray(record.children)) {
    return record.children.some(isPanelLogView);
  }
  return false;
}

/**
 * 面板容器（`<PluginPaneHost />`）：统一承载 `app.mainView`、`workspace.sidePane.tab`、
 * `workspace.bottomPane.tab`、`app.dialog` 与 `settings.tab` 中的 `native` 或隔离 `page`。
 */
export function PluginPaneHost({
  className,
  confirmation,
  frozenContext,
  onClose,
  pluginId,
  presentation = "embedded",
  sessionId,
  surfaceId,
  title,
  titleI18n,
}: PluginPaneHostProps) {
  const dir = useOptionalPluginGuiDirectory();
  const { intl, locale } = useZCodeIntl();
  const [narrow, setNarrow] = useState(() => isNarrowPluginViewport());

  useEffect(() => {
    if (presentation !== "auto" || typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia(`(max-width: ${PLUGIN_GUI_NARROW_BREAKPOINT_PX - 1}px)`);
    const update = () => setNarrow(mq.matches);
    update();
    mq.addEventListener?.("change", update);
    return () => mq.removeEventListener?.("change", update);
  }, [presentation]);

  const contribution = dir?.contributions.find(
    (entry) =>
      entry.container === "panel" &&
      entry.pluginId === pluginId &&
      (entry.surfaceId === surfaceId || entry.contributionId === surfaceId),
  );

  if (!contribution) return null;

  const heading =
    resolveLocalizedText(locale, title, titleI18n) ??
    resolvePluginContributionTitle(contribution, locale);
  const useDialog = presentation === "dialog";
  const useSheet = presentation === "sheet" || (presentation === "auto" && narrow);
  const effectiveSessionId =
    contribution.scope === "session" ? (sessionId ?? dir?.activeSessionId) : sessionId;
  const fullBleedPanelLog = contribution.renderer === "native" && isPanelLogView(contribution.view);

  const body = (
    <PluginSurfaceBody
      confirmation={contribution.slot === "app.dialog" ? confirmation : undefined}
      contribution={contribution}
      frozenContext={frozenContext}
      onClose={onClose}
      pageClassName="min-h-0 flex-1"
      sessionId={effectiveSessionId}
    />
  );

  if (useDialog) {
    return (
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) onClose?.();
        }}
      >
        <DialogContent
          aria-describedby={undefined}
          className={cn(
            "flex max-h-[min(680px,calc(100vh-2rem))] w-[min(520px,calc(100%-2rem))] flex-col gap-0 overflow-hidden p-0",
            className,
          )}
          data-testid="plugin-pane-dialog"
          showCloseButton={false}
        >
          <header className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-4 py-3">
            <DialogTitle className="min-w-0 truncate text-ui-base font-medium text-foreground">
              {heading}
            </DialogTitle>
            {onClose ? (
              <Button
                aria-label={intl.formatMessage({ id: "pluginUi.gui.closePanel" })}
                data-testid="plugin-pane-dialog-close"
                onClick={onClose}
                size="icon-sm"
                type="button"
                variant="ghost"
              >
                <X className="size-4" />
              </Button>
            ) : null}
          </header>
          <div className="min-h-0 flex-1 overflow-auto bg-popover p-4">{body}</div>
        </DialogContent>
      </Dialog>
    );
  }

  if (useSheet) {
    return (
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) onClose?.();
        }}
      >
        <DialogContent
          aria-describedby={undefined}
          className={cn(
            "inset-0 flex h-dvh w-screen max-w-none translate-x-0 translate-y-0 flex-col overflow-hidden rounded-none border-0 p-0",
            className,
          )}
          data-testid="plugin-pane-sheet"
          showCloseButton={false}
        >
          <header className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border bg-header px-3">
            <DialogTitle className="min-w-0 truncate text-ui-base font-medium text-foreground">
              {heading}
            </DialogTitle>
            {onClose ? (
              <Button
                aria-label={intl.formatMessage({ id: "pluginUi.gui.closePanel" })}
                data-testid="plugin-pane-sheet-close"
                onClick={onClose}
                size="icon-sm"
                type="button"
                variant="ghost"
              >
                <X className="size-4" />
              </Button>
            ) : null}
          </header>
          <div
            className={cn(
              "flex min-h-0 flex-1 flex-col",
              fullBleedPanelLog
                ? "overflow-hidden bg-panel"
                : contribution.renderer === "page"
                  ? "overflow-hidden bg-background"
                  : "overflow-auto p-3",
            )}
          >
            {body}
          </div>
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <div
      className={cn(
        "flex h-full min-h-0 w-full flex-col overflow-hidden",
        fullBleedPanelLog
          ? "bg-panel"
          : contribution.renderer === "native"
            ? "overflow-auto bg-background p-3"
            : "bg-background",
        className,
      )}
      data-testid={`plugin-pane:${contribution.pluginId}/${contribution.surfaceId}`}
    >
      {body}
    </div>
  );
}
