import { useZCodeIntl } from "../i18n/IntlProvider.js";

/**
 * 安装后授权部分失败：包已装上但某个权限没写成功，必须单独可见，
 * 不能混进目录错误（那会被当成读取失败）。
 */
export function PluginInstallReviewPartialNotice({ failure }: { failure: string | null }) {
  const { intl } = useZCodeIntl();
  if (!failure) return null;
  return (
    <p
      role="status"
      data-testid="picode-plugin-install-review-partial"
      className="rounded-lg bg-warning/10 px-3 py-2 text-ui-sm text-warning"
    >
      {intl.formatMessage(
        { id: "settings.plugins.installReview.partialGrantFailure" },
        { error: failure },
      )}
    </p>
  );
}
