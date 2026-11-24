/** 贡献与清单校验共用的纯函数原语；不读文件、不写诊断。 */

export const CONTRIBUTION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
export const CONTRIBUTION_TITLE_MAX_CHARS = 200;
export const CONTRIBUTION_PATH_MAX_CHARS = 200;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isContributionId(value: string): boolean {
  return CONTRIBUTION_ID_PATTERN.test(value);
}

export function asText(value: unknown, maxChars: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  return trimmed.slice(0, maxChars);
}

export function asStringList(value: unknown, maxItems: number, maxChars: number): string[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > maxItems) return null;
  const items: string[] = [];
  for (const entry of value) {
    const text = asText(entry, maxChars);
    if (!text) return null;
    items.push(text);
  }
  return items;
}
