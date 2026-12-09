import { useCallback, useLayoutEffect, useMemo, useState } from "react";
import type { PluginContextChoice } from "@picode/shared";
import type { PluginGuiMentionItem } from "@/native-plugin-gui/index.js";
export type UpdatePluginContexts = (
  update: (list: PluginContextChoice[]) => PluginContextChoice[],
) => void;
type Notice = "pluginUi.contextPreview.reselect" | "pluginUi.contextPreview.limit";
const idOf = (c: PluginContextChoice) =>
  JSON.stringify([c.reference.contributionId, c.reference.preview.id]);
const unique = (a: PluginContextChoice, b: PluginContextChoice) =>
  a.reference.pluginId === b.reference.pluginId && idOf(a) === idOf(b);
export function useScopedPluginMentions(
  key: string,
  choices: PluginContextChoice[] | undefined,
  update: UpdatePluginContexts | undefined,
) {
  const lease = useMemo(() => ({ alive: true, pending: 0 }), [key]);
  const [legacy, setLegacy] = useState<{ lease: typeof lease; items: PluginGuiMentionItem[] }>();
  const [progress, setProgress] = useState<{ lease: typeof lease; count: number }>();
  const [notice, setNotice] = useState<{ lease: typeof lease; id: Notice }>();
  useLayoutEffect(() => {
    lease.alive = true;
    return () => {
      lease.alive = false;
    };
  }, [lease]);
  const unavailable = useCallback(() => {
    if (lease.alive) setNotice({ lease, id: "pluginUi.contextPreview.reselect" });
  }, [lease]);
  const select = useCallback(
    (item: PluginGuiMentionItem) => {
      if (!lease.alive) return false;
      if (item.loadPreview) {
        if (!update) return false;
        const isRevision = choices?.some(
          (c) => c.reference.pluginId === item.pluginId && idOf(c) === item.id,
        );
        if (!isRevision && (choices?.length ?? 0) + lease.pending >= 4) {
          setNotice({ lease, id: "pluginUi.contextPreview.limit" });
          return false;
        }
        setNotice(undefined);
        setProgress({ lease, count: ++lease.pending });
        return item
          .loadPreview()
          .then(
            (choice) => {
              if (!lease.alive) return false;
              if (!choice) {
                unavailable();
                return false;
              }
              update((prev) => {
                const remaining = prev.filter((c) => !unique(c, choice));
                return remaining.length >= 4 ? prev : [...remaining, choice];
              });
              return true;
            },
            () => {
              unavailable();
              return false;
            },
          )
          .finally(() => {
            lease.pending--;
            if (lease.alive) setProgress({ lease, count: lease.pending });
          });
      }
      setLegacy((old) => {
        const prev = old?.lease === lease ? old.items : [];
        return prev.some((i) => i.pluginId === item.pluginId && i.id === item.id)
          ? old
          : { lease, items: [...prev, item] };
      });
      return true;
    },
    [lease, choices, update, unavailable],
  );
  const remove = useCallback(
    (pluginId: string, id: string) => {
      if (!lease.alive) return;
      setNotice(undefined);
      setLegacy((old) =>
        old?.lease === lease
          ? { lease, items: old.items.filter((i) => i.pluginId !== pluginId || i.id !== id) }
          : old,
      );
      update?.((list) => list.filter((c) => c.reference.pluginId !== pluginId || idOf(c) !== id));
    },
    [update, lease],
  );
  const items = useMemo(
    () =>
      [
        ...(legacy?.lease === lease ? legacy.items : []),
        ...(choices ?? []).map((choice) => ({
          pluginId: choice.reference.pluginId,
          id: idOf(choice),
          label: choice.reference.preview.label,
          payload: null,
          choice,
        })),
      ] as PluginGuiMentionItem[],
    [choices, legacy, lease],
  );
  return {
    items,
    select,
    remove,
    unavailable,
    pending: progress?.lease === lease && progress.count > 0,
    notice: notice?.lease === lease ? notice.id : undefined,
  };
}
