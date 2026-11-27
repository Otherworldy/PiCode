import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { ArrowLeft, Check, Copy, ExternalLink } from "lucide-react";
import type { ZCodePiProviderAuthStatus, ZCodePiProviderAuthViewEvent } from "@picode/shared";
import { Button } from "@/components/ui/button.js";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog.js";
import { Input } from "@/components/ui/input.js";
import { Spinner } from "@/components/ui/spinner.js";
import { usePiProviderAuth } from "@/hooks/usePiProviderAuth.js";
import { usePlatform } from "@/hooks/usePlatform.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { filterCatalogList } from "@/settings/modelCatalogFilters.js";

type Prompt = Extract<ZCodePiProviderAuthViewEvent, { kind: "prompt" }>["prompt"];

const CHIP_CLASS =
  "rounded-md bg-surface px-1.5 py-0.5 text-ui-sm text-foreground-subtle ring-1 ring-border";

function AuthPromptForm({ prompt, answer }: { prompt: Prompt; answer: (value: string) => void }) {
  const { intl } = useZCodeIntl();
  const [value, setValue] = useState("");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    answer(value);
  };
  return (
    <form className="space-y-2" onSubmit={submit}>
      <label className="block space-y-2 text-ui-base">
        <span className="text-foreground-subtle">{prompt.message}</span>
        {prompt.type === "select" ? (
          <select
            className="block w-full rounded-md border border-input-border bg-input p-2 text-ui-base"
            value={value}
            onChange={(event) => setValue(event.target.value)}
          >
            <option value="" disabled>
              {intl.formatMessage({ id: "settings.piAuth.choose" })}
            </option>
            {prompt.options.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
                {option.description ? ` — ${option.description}` : ""}
              </option>
            ))}
          </select>
        ) : (
          <Input
            size="lg"
            data-testid="pi-provider-auth-answer"
            type={prompt.type === "secret" ? "password" : "text"}
            value={value}
            onChange={(event) => setValue(event.target.value)}
            placeholder={prompt.placeholder}
            autoComplete="off"
            spellCheck={false}
          />
        )}
      </label>
      <Button type="submit" size="lg" disabled={prompt.type === "select" && !value}>
        {intl.formatMessage({ id: "settings.piAuth.submit" })}
      </Button>
    </form>
  );
}

function httpsUrl(value: string): string | undefined {
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && !url.username && !url.password) return url.href;
  } catch {
    return undefined;
  }
  return undefined;
}

function oauthProvidersOf(providers: readonly ZCodePiProviderAuthStatus[]) {
  return providers.filter((provider) => provider.methods.some(({ type }) => type === "oauth"));
}

/**
 * OAuth 入口只有一颗按钮：点开才列出 Pi 报告支持 OAuth 的供应商，
 * 登录过程中把弹窗切成引导视图，凭据状态仍由 Host 回读。
 */
export function PiProviderAuthSection({
  workspacePath,
  workspaceIdentity,
  refreshCatalog,
  catalogSyncRevision,
  onProvidersLoaded,
}: {
  workspacePath: string;
  workspaceIdentity?: string;
  refreshCatalog: () => void;
  /** Host 目录因后台扩展预注册或运行时刷新发生变化时递增，用于刷新 OAuth 供应商列表。 */
  catalogSyncRevision?: number;
  /** 仅用于设置页顶部汇总，不在此重复请求 Pi 认证状态。 */
  onProvidersLoaded?: (providers: readonly ZCodePiProviderAuthStatus[]) => void;
}) {
  const { intl } = useZCodeIntl();
  const platform = usePlatform();
  const { view, actions } = usePiProviderAuth(workspacePath, workspaceIdentity, refreshCatalog);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeProviderId, setActiveProviderId] = useState<string>();
  const message = (key: string, values?: Record<string, string | number>) =>
    intl.formatMessage({ id: `settings.piAuth.${key}` }, values);

  const oauthProviders = useMemo(() => oauthProvidersOf(view.providers ?? []), [view.providers]);
  const filtered = useMemo(
    () =>
      filterCatalogList(oauthProviders, query, (provider) => [
        provider.name,
        provider.providerId,
        ...provider.methods.map(({ name }) => name),
      ]),
    [oauthProviders, query],
  );
  const activeProvider = oauthProviders.find(({ providerId }) => providerId === activeProviderId);
  const guided = Boolean(view.busy && activeProvider);
  const notice = view.notice;

  const lastSyncedRevisionRef = useRef(catalogSyncRevision ?? 0);

  useEffect(() => {
    if (view.providers) onProvidersLoaded?.(view.providers);
  }, [onProvidersLoaded, view.providers]);

  useEffect(() => {
    if (
      !actions ||
      catalogSyncRevision === undefined ||
      catalogSyncRevision <= lastSyncedRevisionRef.current ||
      view.busy
    ) {
      return;
    }
    lastSyncedRevisionRef.current = catalogSyncRevision;
    void actions.load();
  }, [actions, catalogSyncRevision, view.busy]);

  const openExternal = (rawUrl: string, label: string) => {
    const url = httpsUrl(rawUrl);
    return url ? (
      <Button type="button" variant="outline" size="lg" onClick={() => platform.openExternal(url)}>
        <ExternalLink data-icon="inline-start" />
        {label}
      </Button>
    ) : null;
  };

  const startLogin = (providerId: string) => {
    setActiveProviderId(providerId);
    void actions?.start(providerId);
  };

  const leaveGuided = () => {
    setActiveProviderId(undefined);
    setQuery("");
    if (view.busy) void actions?.cancel();
  };

  const statusOf = (provider: ZCodePiProviderAuthStatus) =>
    provider.storedCredential === "oauth"
      ? message("oauthConnected")
      : provider.configured
        ? message("configured")
        : message("unconfigured");

  return (
    <>
      <Button
        type="button"
        size="lg"
        disabled={view.providers === null}
        onClick={() => setOpen(true)}
        data-testid="pi-provider-auth-open"
      >
        {message("login")}
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next && view.busy) leaveGuided();
          setOpen(next);
        }}
      >
        <DialogContent
          data-testid="pi-provider-auth-dialog"
          className="max-h-[min(640px,85vh)] w-full max-w-[520px] gap-3"
        >
          {guided && activeProvider ? (
            <>
              <div className="flex items-start gap-2 pr-8">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-lg"
                  aria-label={message("back")}
                  onClick={leaveGuided}
                >
                  <ArrowLeft />
                </Button>
                <div className="min-w-0">
                  <DialogTitle className="truncate text-ui-lg font-medium">
                    {activeProvider.name}
                  </DialogTitle>
                  <p className="text-ui-sm text-foreground-subtle">{message("flowSubtitle")}</p>
                </div>
              </div>

              {(notice?.type === "auth_url" || notice?.type === "device_code") && (
                <div className="space-y-2 rounded-lg border border-border bg-surface p-3">
                  <div className="text-ui-sm font-medium text-foreground-subtle">
                    {message("stepOpen")}
                  </div>
                  {notice.type === "auth_url" ? (
                    <>
                      {notice.instructions && (
                        <p className="text-ui-base text-foreground-subtle">{notice.instructions}</p>
                      )}
                      {openExternal(notice.url, message("open"))}
                    </>
                  ) : (
                    <div className="flex flex-wrap items-center gap-2">
                      <code className="select-all font-mono text-ui-lg">{notice.userCode}</code>
                      {notice.copyCodeOnConfirm !== false && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() =>
                            void navigator.clipboard
                              .writeText(notice.userCode)
                              .catch(() => undefined)
                          }
                        >
                          <Copy data-icon="inline-start" />
                          {message("copy")}
                        </Button>
                      )}
                      {notice.openBrowserOnConfirm !== false &&
                        openExternal(notice.verificationUri, message("open"))}
                    </div>
                  )}
                </div>
              )}

              {notice?.type === "info" && (
                <div className="space-y-2 text-ui-base text-foreground-subtle">
                  <p>{notice.message}</p>
                  <div className="flex flex-wrap gap-2">
                    {notice.links?.map((link, index) =>
                      openExternal(link.url, link.label ?? message("open") + ` ${index + 1}`),
                    )}
                  </div>
                </div>
              )}

              {view.prompts.slice(0, 1).map(({ requestId, prompt }) => (
                <div key={requestId} className="rounded-lg border border-border bg-surface p-3">
                  <div className="mb-2 text-ui-sm font-medium text-foreground-subtle">
                    {message("stepCode")}
                  </div>
                  <AuthPromptForm
                    prompt={prompt}
                    answer={(value) => void actions?.answer(requestId, value)}
                  />
                </div>
              ))}

              <div
                role="status"
                className="flex items-center gap-2 text-ui-sm text-foreground-subtle"
              >
                <Spinner className="size-3.5" />
                {view.progress ?? message("waiting")}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
                <p className="text-ui-xs text-foreground-subtlest">{message("cancelHint")}</p>
                <Button
                  type="button"
                  variant="outline"
                  size="lg"
                  onClick={leaveGuided}
                  data-testid="pi-provider-auth-cancel"
                >
                  {message("cancel")}
                </Button>
              </div>
            </>
          ) : (
            <>
              <div className="min-w-0 pr-8">
                <DialogTitle className="text-ui-lg font-medium">
                  {message("dialogTitle")}
                </DialogTitle>
                <p className="mt-1 text-ui-sm text-foreground-subtle">{message("description")}</p>
              </div>

              <Input
                size="lg"
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={message("searchProviders")}
                aria-label={message("searchProviders")}
              />

              {view.providers === null ? (
                <p className="text-ui-base text-foreground-subtle">{message("loading")}</p>
              ) : oauthProviders.length === 0 ? (
                <p className="text-ui-base text-foreground-subtle">{message("empty")}</p>
              ) : filtered.length === 0 ? (
                <p className="text-ui-base text-foreground-subtle">{message("noResults")}</p>
              ) : (
                <div className="-mx-1 max-h-[min(380px,52vh)] overflow-y-auto px-1">
                  {filtered.map((provider) => {
                    const blocked = provider.storedCredential === "api_key";
                    const logout = provider.storedCredential === "oauth";
                    return (
                      <div
                        key={provider.providerId}
                        className="flex items-center gap-3 border-t border-border py-2.5 first:border-t-0"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="truncate text-ui-base font-medium">
                              {provider.name}
                            </span>
                            <span className={CHIP_CLASS}>{statusOf(provider)}</span>
                          </div>
                          <div className="mt-0.5 truncate text-ui-sm text-foreground-subtle">
                            {provider.methods.map(({ name }) => name).join(" · ")}
                            {blocked ? ` · ${message("stored-api-key")}` : ""}
                          </div>
                        </div>
                        <Button
                          type="button"
                          variant={logout ? "outline" : "default"}
                          size="lg"
                          disabled={view.busy || blocked}
                          data-testid={`pi-provider-auth-${logout ? "logout" : "login"}-${provider.providerId}`}
                          onClick={() =>
                            logout
                              ? void actions?.logout(provider.providerId)
                              : startLogin(provider.providerId)
                          }
                        >
                          {logout && <Check data-icon="inline-start" />}
                          {message(logout ? "logout" : "login")}
                        </Button>
                      </div>
                    );
                  })}
                </div>
              )}

              {view.problem && (
                <p role="alert" className="text-ui-base text-destructive">
                  {message(view.problem)}
                </p>
              )}
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
