import type { INativePluginGuiService } from "@picode/services";
import type { PluginGuiHostWorkspace, PluginGuiMentionItem } from "../contract.js";
export async function searchStructuredMentions(
  service: INativePluginGuiService,
  workspace: PluginGuiHostWorkspace,
  sessionId: string | undefined,
  query: string,
  current: () => boolean,
): Promise<PluginGuiMentionItem[]> {
  if (query.length > 256 || !current()) return [];
  const dir = await service
    .request({
      kind: "listContextProviders",
      format: 1,
      workspace,
      ...(sessionId ? { sessionId } : {}),
    })
    .catch(() => null);
  if (!current() || dir?.status !== "contributions") return [];
  const results = await Promise.all(
    dir.contributions
      .filter(
        (p) =>
          p.contextReferenceVersion === 1 && p.viewId && (p.scope === "workspace" || sessionId),
      )
      .slice(0, 8)
      .map(async (p) => {
        const base = {
          kind: "queryContextReference" as const,
          format: 1 as const,
          workspace,
          ...(sessionId ? { sessionId } : {}),
          pluginId: p.pluginId,
          contributionId: p.contributionId,
          viewId: p.viewId!,
        };
        const list = await service
          .request({ ...base, input: { step: "search", query } })
          .catch(() => null);
        if (
          !current() ||
          list?.status !== "contextReference" ||
          list.response.kind !== "candidates"
        )
          return [];
        return list.response.items.map((item) => ({
          ...item,
          id: JSON.stringify([p.contributionId, item.id]),
          pluginId: p.pluginId,
          payload: null,
          loadPreview: async () => {
            const preview = await service
              .request({ ...base, input: { step: "preview", id: item.id } })
              .catch(() => null);
            return preview?.status === "contextReference" && preview.response.kind === "preview"
              ? { receipt: preview.response.receipt, reference: preview.response.reference }
              : undefined;
          },
        }));
      }),
  );
  return current() ? results.flat().slice(0, 64) : [];
}
