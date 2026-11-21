import { Loader2, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import {
  capabilityKindDescriptionId,
  capabilityKindLabelId,
} from "@/settings/pluginCapabilityKind.js";
import {
  collectGrantPlan,
  pluginInstallSourceLabel,
  type PendingPluginInstallReview,
} from "@/store/pluginInstallReview.js";

/**
 * 安装权限确认框：Host 预览到的宿主能力是唯一内容源，UI 只转述、不推断。
 * 「安装并授权」只授予来源可授权的能力；不可授权的条目照样列出权限，但只能安装。
 * 提交期间不接受第二次点击，也不能被关闭（取消与关闭走同一个 discard）。
 */
export function PluginInstallReviewDialog({
  review,
  committing,
  onCancel,
  onChoice,
}: {
  review: PendingPluginInstallReview | null;
  committing: boolean;
  onCancel: () => void;
  onChoice: (choice: "install" | "install-and-grant") => void;
}) {
  const { intl } = useZCodeIntl();
  const grantPlan = review ? collectGrantPlan(review.reviewed) : [];
  const grantable = grantPlan.reduce((total, entry) => total + entry.capabilities.length, 0);
  const sourceLabel = review ? pluginInstallSourceLabel(review.source) : "";
  return (
    <Dialog
      open={review !== null}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      {review ? (
        <DialogContent
          data-testid="picode-plugin-install-review-dialog"
          data-plugin-source={sourceLabel}
          className="max-w-lg"
        >
          <DialogHeader>
            <DialogTitle>
              {intl.formatMessage(
                { id: "settings.plugins.installReview.title" },
                { name: sourceLabel },
              )}
            </DialogTitle>
            <DialogDescription>
              {intl.formatMessage({ id: "settings.plugins.installReview.description" })}
            </DialogDescription>
          </DialogHeader>
          <div className="max-h-[50vh] space-y-3 overflow-y-auto">
            {review.reviewed.map((entry) => (
              <section
                key={entry.pluginId}
                data-testid="picode-plugin-install-review-plugin"
                data-plugin-id={entry.pluginId}
                className="space-y-2 rounded-xl border border-border bg-surface px-3 py-2"
              >
                <h3 className="min-w-0 break-all text-ui-base font-medium text-foreground">
                  {entry.pluginId}
                </h3>
                <ul className="space-y-2">
                  {entry.capabilities.map((kind) => (
                    <li
                      key={kind}
                      data-testid="picode-plugin-install-review-capability"
                      data-capability-kind={kind}
                      className="space-y-0.5"
                    >
                      <span className="text-ui-base text-foreground">
                        {intl.formatMessage({ id: capabilityKindLabelId(kind) })}
                        {entry.unsupportedCapabilities?.includes(kind) ? (
                          <span className="ml-2 text-ui-xs text-foreground-subtle">
                            {intl.formatMessage({
                              id: "settings.plugins.capability.state.unsupported",
                            })}
                          </span>
                        ) : null}
                      </span>
                      <p className="text-ui-xs text-foreground-subtle">
                        {intl.formatMessage({ id: capabilityKindDescriptionId(kind) })}
                      </p>
                    </li>
                  ))}
                </ul>
                {!entry.canAuthorize ? (
                  <p
                    data-testid="picode-plugin-install-review-not-eligible"
                    data-plugin-id={entry.pluginId}
                    className="text-ui-xs text-warning"
                  >
                    {intl.formatMessage({ id: "settings.plugins.installReview.notEligible" })}
                  </p>
                ) : null}
              </section>
            ))}
          </div>
          <DialogFooter className="gap-2 sm:justify-end">
            <Button
              type="button"
              variant="outline"
              size="lg"
              data-testid="picode-plugin-install-review-cancel"
              disabled={committing}
              onClick={onCancel}
            >
              {intl.formatMessage({ id: "common.cancel" })}
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="lg"
              data-testid="picode-plugin-install-review-install-only"
              disabled={committing}
              onClick={() => onChoice("install")}
            >
              {intl.formatMessage({ id: "settings.plugins.installReview.installOnly" })}
            </Button>
            {grantable > 0 ? (
              <Button
                type="button"
                size="lg"
                data-testid="picode-plugin-install-review-install-grant"
                disabled={committing}
                onClick={() => onChoice("install-and-grant")}
              >
                {committing ? (
                  <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <ShieldCheck className="size-3.5" aria-hidden="true" />
                )}
                {intl.formatMessage({ id: "settings.plugins.installReview.installAndGrant" })}
              </Button>
            ) : null}
          </DialogFooter>
          {grantable > 0 ? (
            <p className="text-ui-xs text-foreground-subtle">
              {intl.formatMessage(
                { id: "settings.plugins.installReview.grantSummary" },
                { count: grantable },
              )}
            </p>
          ) : null}
        </DialogContent>
      ) : null}
    </Dialog>
  );
}
