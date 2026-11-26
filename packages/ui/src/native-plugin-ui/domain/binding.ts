import {
  isPluginUiI18nText,
  isPluginUiStateBinding,
  type PluginUiBindable,
  type PluginUiI18nText,
  type PluginUiLocalizedText,
  type PluginUiScalar,
  type PluginUiStateBinding,
  type PluginUiTextBindable,
} from "@picode/plugin-sdk";
import { resolveLocalizedText } from "@picode/shared";

export interface PluginUiBindingScope {
  state?: Record<string, unknown>;
  item?: unknown;
  itemAs?: string;
}

const BLOCKED_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function resolveI18nObject(
  expr: PluginUiI18nText,
  scope: PluginUiBindingScope,
  locale: string,
): string {
  const template = resolveLocalizedText(locale, undefined, expr.$i18n) ?? "";
  if (!expr.params || Object.keys(expr.params).length === 0) return template;
  const resolved = resolveButtonParams(expr.params, scope);
  if (!resolved) return template;
  return template.replace(/\{([A-Za-z0-9_.-]+)\}/gu, (full, key: string) => {
    if (!Object.prototype.hasOwnProperty.call(resolved, key)) return full;
    const val = resolved[key];
    return val === null || val === undefined ? "" : String(val);
  });
}

function resolveRuntimeOrLiteralText(
  resolved: unknown,
  scope: PluginUiBindingScope,
  locale: string,
): string {
  if (typeof resolved === "string") return resolved;
  if (typeof resolved === "number" || typeof resolved === "boolean") return String(resolved);
  if (isPluginUiI18nText(resolved)) {
    return resolveI18nObject(resolved, scope, locale);
  }
  return "";
}

export function resolveBindPath(path: string, scope: PluginUiBindingScope): unknown {
  const segments = path.split(".");
  if (segments.length === 0 || segments.length > 8) return undefined;
  const first = segments[0]!;
  let current: unknown;
  let startIndex = 0;

  if (first === "$item" || (scope.itemAs && first === scope.itemAs)) {
    current = scope.item;
    startIndex = 1;
  } else if (first === "$state") {
    current = scope.state;
    startIndex = 1;
  } else {
    current = scope.state;
    startIndex = 0;
  }

  for (let i = startIndex; i < segments.length; i += 1) {
    const key = segments[i]!;
    if (!key || BLOCKED_KEYS.has(key)) return undefined;
    if (typeof current !== "object" || current === null || Array.isArray(current)) {
      if (Array.isArray(current) && /^\d+$/.test(key)) {
        current = current[Number(key)];
        continue;
      }
      return undefined;
    }
    if (!Object.prototype.hasOwnProperty.call(current, key)) return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

export function resolveBindable<T>(value: PluginUiBindable<T>, scope: PluginUiBindingScope): T {
  if (!isPluginUiStateBinding(value)) return value;
  const resolved = resolveBindPath(value.$bind, scope);
  return resolved === undefined ? (value.fallback as T) : (resolved as T);
}

export function resolveBindableString(
  value: PluginUiBindable<string> | PluginUiTextBindable | PluginUiLocalizedText,
  scope: PluginUiBindingScope,
  locale = "en-US",
): string {
  if (isPluginUiStateBinding(value)) {
    const resolved = resolveBindPath(value.$bind, scope);
    if (resolved !== undefined) {
      return resolveRuntimeOrLiteralText(resolved, scope, locale);
    }
    if (value.fallback === undefined) return "";
    return resolveRuntimeOrLiteralText(value.fallback, scope, locale);
  }
  return resolveRuntimeOrLiteralText(value, scope, locale);
}

export function evaluateWhen(
  when: PluginUiStateBinding<boolean> | undefined,
  scope: PluginUiBindingScope,
): boolean {
  if (!when) return true;
  return Boolean(resolveBindable<unknown>(when, scope));
}

export function resolveButtonParams(
  params: Record<string, PluginUiBindable<PluginUiScalar>> | undefined,
  scope: PluginUiBindingScope,
): Record<string, PluginUiScalar> | undefined {
  if (!params) return undefined;
  const out: Record<string, PluginUiScalar> = {};
  for (const [k, raw] of Object.entries(params)) {
    if (BLOCKED_KEYS.has(k)) continue;
    const val = resolveBindable<unknown>(raw, scope);
    if (typeof val === "string" || typeof val === "number" || typeof val === "boolean" || val === null) {
      out[k] = val;
    } else {
      out[k] = null;
    }
  }
  return out;
}
