import { useSessionSurfaceObservations } from "./useSessionSurfaceObservations.js";
import { Puzzle, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { cn } from "@/components/lib/utils.js";
import { Button } from "@/components/ui/button.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import type { PluginGuiContribution, PluginGuiMentionItem } from "../contract.js";
import { usePluginGuiSlot } from "../store/PluginGuiDirectoryStore.js";

import { useOptionalServices } from "@/hooks/useServices.js";
import {searchStructuredMentions} from "./structuredMentionSearch.js";
const EMPTY_MENTION_ITEMS: PluginGuiMentionItem[] = [];
const EMPTY_MENTION_PROVIDERS: readonly PluginGuiContribution[] = [];

/**
 * 订阅 `session.composer.contextProvider` 的 `@` 上下文数据源并执行防抖查询。
 * 零贡献时不发起任何后台请求，直接返回空数组。
 */
export function usePluginMentionSuggestions(input: {
  workspaceKey:string;
  query: string;
  sessionId?: string;
  enabled: boolean;
}) {
  const { contributions, dir } = usePluginGuiSlot("session.composer.contextProvider", {
    sessionId: input.sessionId??null,
  });
  const service=useOptionalServices()?.nativePluginGuiService;
  const workspace=dir?.workspaceKey===input.workspaceKey?dir.workspace:null;
  const providers = useMemo(() => {
    const filtered = contributions.filter((entry) => entry.container === "mention" && !!input.sessionId);
    return filtered.length === 0 ? EMPTY_MENTION_PROVIDERS : filtered;
  }, [contributions,input.sessionId]);
  useSessionSurfaceObservations(workspace ?? null, input.sessionId, input.enabled ? providers : []);
  const call = workspace?dir?.call:undefined;
  const searchKey=JSON.stringify([workspace?.workspaceIdentity?.trim()||workspace?.workspacePath,workspace?.remoteSessionId,input.sessionId,input.query,input.enabled]);
  const [result,setResult]=useState<{key:string;items:PluginGuiMentionItem[]}>();
  const items=result?.key===searchKey?result.items:EMPTY_MENTION_ITEMS;

  useEffect(() => {
    if (!input.enabled || !call || (!providers.length && (!service||!workspace))) {
      // 修复：items 已为空时保持引用稳定，防止在父级重渲染或空状态重置时
      // 无条件创建新 `[]` 触发 React 连续更新栈溢出。
      setResult(undefined);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      const negotiated=service&&workspace?searchStructuredMentions(service,workspace,input.sessionId,input.query,()=>!cancelled):Promise.resolve([]);
      void Promise.all([
        negotiated,...providers.map(async (provider) => {
          const method = provider.actionIds[0] ?? "search";
          const res = await call({
            pluginId: provider.pluginId,
            method,
            sessionId: input.sessionId,
            params: { query: input.query },
            frozenContext: { slot: provider.slot, surfaceId: provider.surfaceId },
          });
          if (res.outcome !== "ok" || !Array.isArray(res.data)) return [];
          const out: PluginGuiMentionItem[] = [];
          for (const raw of res.data) {
            if (typeof raw !== "object" || raw === null || Array.isArray(raw)) continue;
            const row = raw as Record<string, unknown>;
            if (typeof row.id !== "string" || typeof row.label !== "string") continue;
            out.push({
              id: row.id,
              pluginId: provider.pluginId,
              label: row.label,
              ...(typeof row.description === "string" ? { description: row.description } : {}),
              payload: row.payload ?? row,
            });
          }
          return out;
        }),
      ]).then((nested) => {
        if (!cancelled) {
          const flat = nested.flat();
          setResult({key:searchKey,items:flat});
        }
      });
    }, 120);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [call,service,workspace,searchKey, input.enabled, input.query, input.sessionId, providers]);

  return {
    hasProviders: providers.length > 0 || items.length > 0,
    items,
  };
}

/**
 * 输入框上方已选插件上下文标签条（Context Chips）：零条目严格返回 `null`。
 */
export function PluginMentionHost({
  className,
  items,
  onRemove,
}: {
  items: readonly PluginGuiMentionItem[];
  onRemove: (pluginId: string, id: string) => void;
  className?: string;
}) {
  const { intl } = useZCodeIntl();
  if (items.length === 0) return null;

  return (
    <div
      className={cn("flex flex-wrap items-center gap-1.5", className)}
      data-testid="plugin-mention-chips"
    >
      {items.map((item) => (
        <span
          className="inline-flex max-w-64 items-center gap-1 rounded-md border border-border bg-surface px-2 py-0.5 text-ui-xs text-foreground"
          key={`${item.pluginId}:${item.id}`}
        >
          <Puzzle className="size-3 shrink-0 text-foreground-subtle" />
          {item.choice?<details><summary className="cursor-pointer truncate">{item.label} · {item.choice.reference.preview.version}</summary><pre className="max-h-40 overflow-auto whitespace-pre-wrap">{item.choice.reference.preview.content}</pre></details>:<span className="truncate">{item.label}</span>}
          <Button
            aria-label={intl.formatMessage({ id: "pluginUi.modelContext.remove" })}
            className="size-4 p-0 text-foreground-subtlest hover:text-foreground"
            onClick={() => onRemove(item.pluginId, item.id)}
            size="icon-xs"
            type="button"
            variant="ghost"
          >
            <X className="size-3" />
          </Button>
        </span>
      ))}
    </div>
  );
}
