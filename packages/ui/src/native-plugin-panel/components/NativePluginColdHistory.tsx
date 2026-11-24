import { useRef, useState } from "react";
import {
  NATIVE_PLUGIN_HISTORY_MAX_QUERY_CHARS,
  type ZCodeNativePluginHistoryRequest,
  type ZCodeNativePluginHistoryResult,
} from "@picode/shared";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";

import type { ReadColdHistory } from "../contract.js";

export function NativePluginColdHistory({ read }: { read: ReadColdHistory }) {
  const { intl } = useZCodeIntl();
  const [query, setQuery] = useState("");
  const [page, setPage] = useState<ZCodeNativePluginHistoryResult>();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const inFlight = useRef(false);

  async function load(request: ZCodeNativePluginHistoryRequest) {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setFailed(false);
    try {
      setPage(await read(request));
    } catch {
      setPage(undefined);
      setFailed(true);
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  const next = page?.kind === "page" || page?.kind === "search" ? page.page.nextCursor : null;
  const entries =
    page?.kind === "page" ? page.page.entries : page?.kind === "search" ? page.page.matches : [];
  return (
    <section
      className="mt-3 flex min-w-0 flex-col gap-2 border-t border-border pt-3"
      data-testid="native-plugin-cold-history"
    >
      <form
        className="flex min-w-0 flex-wrap items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (!event.nativeEvent.isTrusted) return;
          const normalized = query.trim();
          void load(normalized ? { kind: "search", query: normalized } : { kind: "page" });
        }}
      >
        <Input
          aria-label={intl.formatMessage({ id: "nativePluginPanel.historySearch" })}
          className="min-w-0 flex-1"
          maxLength={NATIVE_PLUGIN_HISTORY_MAX_QUERY_CHARS}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={intl.formatMessage({ id: "nativePluginPanel.historySearch" })}
          value={query}
        />
        <Button type="submit" variant="outline" disabled={pending}>
          {intl.formatMessage({ id: "nativePluginPanel.historyRead" })}
        </Button>
      </form>
      {failed || page?.kind === "error" ? (
        <p role="status" className="text-ui-sm text-foreground-subtle">
          {intl.formatMessage({
            id:
              page?.kind === "error"
                ? "nativePluginPanel.historyRequery"
                : "nativePluginPanel.historyUnavailable",
          })}
        </p>
      ) : null}
      {page?.kind === "page" || page?.kind === "search" ? (
        entries.length > 0 ? (
          <ul className="flex flex-col gap-2">
            {entries.map((entry) => (
              <li className="whitespace-pre-wrap break-words text-ui-sm" key={entry.messageId}>
                {entry.text}
              </li>
            ))}
          </ul>
        ) : (
          <p role="status" className="text-ui-sm text-foreground-subtle">
            {intl.formatMessage({ id: "nativePluginPanel.historyEmpty" })}
          </p>
        )
      ) : null}
      {next ? (
        <Button
          type="button"
          variant="outline"
          className="self-start"
          disabled={pending}
          onClick={(event) => {
            if (!event.nativeEvent.isTrusted) return;
            void load(
              page?.kind === "search"
                ? { kind: "search", query: page.page.query, cursor: next }
                : { kind: "page", cursor: next },
            );
          }}
        >
          {intl.formatMessage({ id: "nativePluginPanel.historyNext" })}
        </Button>
      ) : null}
    </section>
  );
}
