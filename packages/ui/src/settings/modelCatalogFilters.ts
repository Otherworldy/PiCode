import type { ZCodePiModelsMutateResult } from "@picode/shared";

export type CatalogProvider = ZCodePiModelsMutateResult["providers"][number];
type CatalogAvailableModel = NonNullable<ZCodePiModelsMutateResult["availableModels"]>[number];

export interface CatalogProviderProjection {
  id: string;
  name: string;
  api: string;
  baseUrl: string;
  models: CatalogProvider["models"];
  configured?: CatalogProvider;
}

export function projectCatalogProviders(
  configured: readonly CatalogProvider[],
  available: readonly CatalogAvailableModel[],
): CatalogProviderProjection[] {
  const providers = new Map<string, CatalogProviderProjection>();
  for (const provider of configured) {
    providers.set(provider.id, {
      id: provider.id,
      name: provider.name,
      api: provider.api,
      baseUrl: provider.baseUrl,
      models: [...provider.models],
      configured: provider,
    });
  }
  for (const entry of available) {
    let provider = providers.get(entry.providerId);
    if (!provider) {
      provider = {
        id: entry.providerId,
        name: entry.providerName,
        api: entry.providerApi,
        baseUrl: "",
        models: [],
      };
      providers.set(provider.id, provider);
    }
    if (!provider.models.some((model) => model.id === entry.model.id)) {
      provider.models.push(entry.model);
    }
  }
  return [...providers.values()];
}

/** 目录搜索的纯规则：供应商与模型列表共用，避免各自复制 trim/大小写处理。 */
export function normalizeCatalogQuery(query: string): string {
  return query.trim().toLowerCase();
}

export function filterCatalogList<T>(
  items: readonly T[],
  query: string,
  describe: (item: T) => readonly (string | null | undefined)[],
): T[] {
  const normalized = normalizeCatalogQuery(query);
  if (!normalized) return [...items];
  return items.filter((item) =>
    describe(item).some((value) => value?.toLowerCase().includes(normalized)),
  );
}
