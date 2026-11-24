/**
 * Web 启动失败页：启动（或配对手机首次连接）拿不到服务时的唯一出口。
 * 配对手机的终态复用同一布局，只覆盖标题并按需隐藏重试。
 */
export function WebBootstrapErrorScreen({
  title,
  message,
  showRetry = true,
}: {
  /** 覆盖默认标题；配对手机终态用「连接已断开」。 */
  title?: string;
  message: string;
  /** 配对结束 / 被接管时不给重试：重新加载会立刻重建 socket 把另一台设备顶掉。 */
  showRetry?: boolean;
}) {
  const isZh = /^zh\b/i.test(navigator.language);
  return (
    <div className="h-dvh min-h-dvh w-screen bg-background text-foreground">
      <div className="mx-auto flex h-full w-full max-w-lg items-center px-4">
        <section className="w-full rounded-xl border border-card-border bg-card p-5">
          <div className="flex items-center gap-3">
            <span className="size-2 rounded-full bg-destructive" />
            <h1 className="text-ui-xs font-medium">
              {title ?? (isZh ? "Web 启动失败" : "Web bootstrap failed")}
            </h1>
          </div>
          <p className="mt-2 break-all text-ui-xs/relaxed text-foreground-subtle">{message}</p>
          {showRetry ? (
            <button
              type="button"
              className="mt-4 rounded-lg border border-border bg-surface px-3 py-2 text-ui-xs text-foreground-subtle hover:bg-surface-hover"
              onClick={() => {
                window.location.reload();
              }}
            >
              {isZh ? "重试" : "Retry"}
            </button>
          ) : null}
        </section>
      </div>
    </div>
  );
}
