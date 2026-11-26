import type { ZCodePluginStoreListing } from "./picode-protocol/index.js";

const CANONICAL_PLUGIN_NAME_ACRONYMS: Readonly<Record<string, string>> = {
  aws: "AWS",
  mcp: "MCP",
  zcode: "PiCode",
};

/** listing 的多语言字段先精确匹配，再按语言前缀兜底；缺少 base 时再按常见英文/首条回退。 */
export function resolveLocalizedText(
  locale: string,
  base: string | undefined,
  i18n: Record<string, string> | undefined,
): string | undefined {
  if (i18n) {
    if (typeof locale === "string" && locale.length > 0) {
      const exact = i18n[locale];
      if (exact) return exact;
      const normalized = locale.toLowerCase();
      const caseInsensitive = Object.entries(i18n).find(([key]) => key.toLowerCase() === normalized);
      if (caseInsensitive?.[1]) return caseInsensitive[1];
      const language = normalized.split(/[-_]/)[0];
      if (language) {
        const match = Object.entries(i18n).find(
          ([key]) => key.toLowerCase().split(/[-_]/)[0] === language,
        );
        if (match?.[1]) return match[1];
      }
    }
    if (base !== undefined) return base;
    return i18n.default ?? i18n["en-US"] ?? i18n.en ?? Object.values(i18n)[0];
  }
  return base;
}

export function formatCanonicalPluginName(name: string, locale: string): string {
  return name
    .trim()
    .split(/[-_]+/u)
    .filter(Boolean)
    .map(
      (part) =>
        CANONICAL_PLUGIN_NAME_ACRONYMS[part.toLowerCase()] ??
        `${part.charAt(0).toLocaleUpperCase(locale)}${part.slice(1)}`,
    )
    .join(" ");
}

/**
 * 用户可见插件名称只信任与完整 Plugin ID 关联的 listing；缺失时才回退到 canonical slug。
 * 不按裸 manifest name 猜测官方产品名，避免同名 marketplace 插件互相覆盖。
 */
export function resolvePluginDisplayName(
  plugin: {
    name: string;
    displayName?: string;
    displayNameI18n?: Record<string, string>;
    listing?: ZCodePluginStoreListing;
  },
  locale: string,
): string {
  return (
    resolveLocalizedText(locale, plugin.listing?.displayName, plugin.listing?.displayNameI18n) ??
    resolveLocalizedText(locale, plugin.displayName, plugin.displayNameI18n) ??
    formatCanonicalPluginName(plugin.name, locale)
  );
}
