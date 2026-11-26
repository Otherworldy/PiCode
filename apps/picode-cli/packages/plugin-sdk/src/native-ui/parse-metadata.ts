import { asStringList, isContributionId, isRecord } from "../validation.js";
import { boundedText, fail, PLUGIN_UI_LIMITS, type ParseState } from "./parse-state.js";
import {
  isPluginUiStateBinding,
  isValidI18nLocaleKey,
  type PluginUiBindable,
  type PluginUiI18nMap,
} from "./wire.js";

const TOOL_NAME_SLOTS = new Set(["session.tool.renderer", "session.tool.actions"]);
const ICON_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MAX_I18N_LOCALES = 32;

export function parseI18nMap(
  value: unknown,
  maxChars: number,
  path: string,
  state: ParseState,
): PluginUiI18nMap | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) {
    fail(state, `\`${path}\` must be an object mapping locale tags to strings`);
    return undefined;
  }
  const entries = Object.entries(value);
  if (entries.length === 0 || entries.length > MAX_I18N_LOCALES) {
    fail(state, `\`${path}\` must contain 1..${MAX_I18N_LOCALES} locale entries`);
    return undefined;
  }
  const out: PluginUiI18nMap = {};
  for (const [locale, rawText] of entries) {
    if (!isValidI18nLocaleKey(locale)) {
      fail(state, `\`${path}\` contains invalid locale key "${locale}"`);
      return undefined;
    }
    const text = boundedText(rawText, maxChars, `\`${path}.${locale}\``, state);
    if (text === null) return undefined;
    out[locale] = text;
  }
  return out;
}

export function parseIcon(value: unknown, state: ParseState): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!ICON_PATTERN.test(trimmed)) {
    fail(state, "`icon` must match [a-z0-9][a-z0-9-]{0,63}");
    return undefined;
  }
  return trimmed;
}

export function parseBadge(value: unknown, state: ParseState): PluginUiBindable<string> | undefined {
  if (value === undefined) return undefined;
  if (isPluginUiStateBinding(value)) {
    if (value.fallback !== undefined && typeof value.fallback !== "string") {
      fail(state, "`badge.fallback` must be a string");
      return undefined;
    }
    return value as PluginUiBindable<string>;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed || trimmed.length > 64) {
      fail(state, "`badge` must be 1..64 chars");
      return undefined;
    }
    return trimmed;
  }
  fail(state, "`badge` must be a string or {$bind} expression");
  return undefined;
}

export function parseShortcut(value: unknown, slot: string, state: ParseState): string | undefined {
  if (value === undefined) return undefined;
  if (slot !== "app.commandPalette") {
    fail(state, '`shortcut` is only allowed in slot "app.commandPalette"');
    return undefined;
  }
  return boundedText(value, 32, "`shortcut`", state) ?? undefined;
}

export function parseTargetSurfaceId(
  value: unknown,
  container: string,
  state: ParseState,
): string | undefined {
  if (value === undefined) return undefined;
  if (container !== "action") {
    fail(state, "`targetSurfaceId` is only allowed on action-container slots");
    return undefined;
  }
  const id = typeof value === "string" ? value.trim() : "";
  if (!isContributionId(id)) {
    fail(state, "`targetSurfaceId` must match [A-Za-z0-9][A-Za-z0-9_.-]{0,63}");
    return undefined;
  }
  return id;
}

export function parseToolNames(value: unknown, slot: string, state: ParseState): string[] | undefined {
  if (value === undefined) return undefined;
  if (!TOOL_NAME_SLOTS.has(slot)) {
    fail(state, '`toolNames` is only allowed in "session.tool.renderer" and "session.tool.actions"');
    return undefined;
  }
  const list = asStringList(value, PLUGIN_UI_LIMITS.maxToolNames, 128);
  if (!list) {
    fail(state, "`toolNames` must be a non-empty array of tool name strings");
    return undefined;
  }
  return [...new Set(list)];
}

export function parseSurfaceId(value: unknown, state: ParseState): string | undefined {
  if (value === undefined) return undefined;
  const id = typeof value === "string" ? value.trim() : "";
  if (!isContributionId(id)) {
    fail(state, "`surfaceId` must match [A-Za-z0-9][A-Za-z0-9_.-]{0,63}");
    return undefined;
  }
  return id;
}

export function isRunnerEntry(value: string): boolean {
  if (!value.toLowerCase().endsWith(".mjs")) return false;
  if (/[<>:"\\|?*\p{Cc}]/u.test(value)) return false;
  return value.split("/").every((part) => part.length > 0 && !/[. ]$/.test(part));
}

export function isPageEntry(value: string): boolean {
  if (!value.toLowerCase().endsWith(".html")) return false;
  if (value.startsWith("/") || /^[A-Za-z]:/.test(value)) return false;
  return !value.includes("\\") && !value.includes("..");
}

export function isPreviewBridgeEntry(value: string): boolean {
  if (!value.toLowerCase().endsWith(".js")) return false;
  if (value.startsWith("/") || /^[A-Za-z]:/.test(value)) return false;
  if (/[<>:"\\|?*\p{Cc}]/u.test(value)) return false;
  return value.split("/").every((part) => part.length > 0 && part !== "." && part !== "..");
}

export function isPreviewBridgeInsideEntry(entry: string, previewBridge: string): boolean {
  const slash = entry.lastIndexOf("/");
  if (slash <= 0) return true;
  const dir = entry.slice(0, slash);
  return previewBridge.startsWith(`${dir}/`);
}
