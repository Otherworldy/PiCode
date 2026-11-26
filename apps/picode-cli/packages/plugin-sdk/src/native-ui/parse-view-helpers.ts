import { isContributionId, isRecord } from "../validation.js";
import {
  isPluginUiI18nText,
  isPluginUiStateBinding,
  PLUGIN_UI_ICON_NAMES,
  PLUGIN_UI_STEP_GLYPH_STATUSES,
  type PluginUiBindable,
  type PluginUiButtonSize,
  type PluginUiButtonTone,
  type PluginUiCollapsibleVariant,
  type PluginUiFormField,
  type PluginUiGapSize,
  type PluginUiI18nText,
  type PluginUiIconName,
  type PluginUiLayoutAlign,
  type PluginUiLayoutDensity,
  type PluginUiLayoutJustify,
  type PluginUiLocalizedText,
  type PluginUiLogPresentation,
  type PluginUiOpenSurfaceIntent,
  type PluginUiScalar,
  type PluginUiSessionInputSubmit,
  type PluginUiStateBinding,
  type PluginUiStatusTone,
  type PluginUiStepGlyphStatus,
  type PluginUiTextBindable,
  type PluginUiTextSize,
  type PluginUiTextTone,
  type PluginUiTextWeight,
  PLUGIN_UI_SESSION_INPUT_SUBMIT,
} from "./wire.js";
import { parseI18nMap } from "./parse-metadata.js";
import { boundedText, fail, PLUGIN_UI_LIMITS, type ParseState } from "./parse-state.js";

export const STATUS_TONES: readonly PluginUiStatusTone[] = ["neutral", "info", "warning", "danger", "success"];
export const ICON_TONES = ["default", "subtle", "subtlest", ...STATUS_TONES] as const;
export const ICON_NAMES: readonly PluginUiIconName[] = PLUGIN_UI_ICON_NAMES;
export const STEP_GLYPH_STATUSES: readonly PluginUiStepGlyphStatus[] = PLUGIN_UI_STEP_GLYPH_STATUSES;
export const COLLAPSIBLE_VARIANTS: readonly PluginUiCollapsibleVariant[] = [
  "section",
  "composerDrawer",
];
export const BUTTON_TONES: readonly PluginUiButtonTone[] = ["default", "primary", "destructive", "ghost"];
export const BUTTON_SIZES: readonly PluginUiButtonSize[] = ["xs", "sm"];
export const TEXT_TONES: readonly PluginUiTextTone[] = ["default", "subtle", "subtlest", "mono"];
export const TEXT_SIZES: readonly PluginUiTextSize[] = ["sm", "base"];
export const TEXT_WEIGHTS: readonly PluginUiTextWeight[] = ["normal", "medium"];
export const GAP_SIZES: readonly PluginUiGapSize[] = ["none", "xs", "sm", "md"];
export const LIST_GAP_SIZES = ["none", "xs", "sm"] as const;
export const LIST_DIRECTIONS = ["column", "row"] as const;
export const LAYOUT_JUSTIFIES: readonly PluginUiLayoutJustify[] = ["start", "between", "end"];
export const LAYOUT_ALIGNS: readonly PluginUiLayoutAlign[] = ["start", "center", "stretch"];
export const LAYOUT_DENSITIES: readonly PluginUiLayoutDensity[] = ["default", "compact", "header", "item", "toolbar"];
export const LOG_PRESENTATIONS: readonly PluginUiLogPresentation[] = ["card", "panel"];
export const FIELD_TYPES = ["text", "number", "boolean"] as const;
export const COMPOSER_CONTEXT_SLOTS = new Set([
  "session.composer.toolbar",
  "session.composer.actionMenu",
  "session.composer.contextProvider",
]);

export function parseSessionInputSubmit(
  raw: Record<string, unknown>,
  path: string,
  state: ParseState,
): PluginUiSessionInputSubmit | null | undefined {
  if (raw.submits === undefined) return undefined;
  if (raw.submits !== PLUGIN_UI_SESSION_INPUT_SUBMIT) {
    fail(state, `\`${path}.submits\` must be "${PLUGIN_UI_SESSION_INPUT_SUBMIT}"`);
    return null;
  }
  return PLUGIN_UI_SESSION_INPUT_SUBMIT;
}

export function parseBinding<T>(
  raw: unknown,
  path: string,
  state: ParseState,
  validateFallback?: (val: unknown) => boolean,
): PluginUiStateBinding<T> | null | undefined {
  if (raw === undefined) return undefined;
  if (!isPluginUiStateBinding(raw)) {
    fail(state, `\`${path}\` must be a valid {$bind, fallback?} expression`);
    return null;
  }
  if (raw.fallback !== undefined && validateFallback && !validateFallback(raw.fallback)) {
    fail(state, `\`${path}.fallback\` has an invalid value`);
    return null;
  }
  return {
    $bind: raw.$bind,
    ...(raw.fallback !== undefined ? { fallback: raw.fallback as T } : {}),
  };
}

export function parseLocalizedText(
  raw: unknown,
  maxChars: number,
  path: string,
  state: ParseState,
  allowParams = true,
): PluginUiLocalizedText | null {
  if (isRecord(raw) && Object.hasOwn(raw, "$i18n")) {
    if (!isPluginUiI18nText(raw)) {
      fail(state, `\`${path}\` must be a valid {$i18n, params?} object`);
      return null;
    }
    const map = parseI18nMap(raw.$i18n, maxChars, `${path}.$i18n`, state);
    if (!map) return null;
    if (!allowParams && raw.params !== undefined) {
      fail(state, `\`${path}.params\` is not supported here`);
      return null;
    }
    const params = parseBindableParams(raw.params, `${path}.params`, state);
    if (params === null) return null;
    return { $i18n: map, ...(params ? { params } : {}) };
  }
  return boundedText(raw, maxChars, path, state);
}

export function parseBindableString(
  raw: unknown,
  maxChars: number,
  path: string,
  state: ParseState,
): PluginUiBindable<string> | null {
  if (isRecord(raw) && Object.hasOwn(raw, "$bind")) {
    return (
      parseBinding<string>(
        raw,
        path,
        state,
        (v) => typeof v === "string" && v.length <= maxChars,
      ) ?? null
    );
  }
  return boundedText(raw, maxChars, path, state);
}

export function parseBindableText(
  raw: unknown,
  maxChars: number,
  path: string,
  state: ParseState,
): PluginUiTextBindable | null {
  if (isRecord(raw) && Object.hasOwn(raw, "$bind")) {
    if (!isPluginUiStateBinding(raw)) {
      fail(state, `\`${path}\` must be a valid {$bind, fallback?} expression`);
      return null;
    }
    let fallback: PluginUiLocalizedText | undefined;
    if (raw.fallback !== undefined) {
      if (isRecord(raw.fallback) && Object.hasOwn(raw.fallback, "$i18n")) {
        const parsedFallback = parseLocalizedText(raw.fallback, maxChars, `${path}.fallback`, state);
        if (!parsedFallback) return null;
        fallback = parsedFallback;
      } else if (typeof raw.fallback === "string" && raw.fallback.length <= maxChars) {
        fallback = raw.fallback;
      } else {
        fail(state, `\`${path}.fallback\` has an invalid value`);
        return null;
      }
    }
    return {
      $bind: raw.$bind,
      ...(fallback !== undefined ? { fallback } : {}),
    };
  }
  return parseLocalizedText(raw, maxChars, path, state);
}

export function parseBindableEnum<T extends string>(
  raw: unknown,
  allowed: readonly T[],
  path: string,
  state: ParseState,
): PluginUiBindable<T> | null | undefined {
  if (raw === undefined) return undefined;
  if (isRecord(raw) && Object.hasOwn(raw, "$bind")) {
    return parseBinding<T>(raw, path, state, (v) => allowed.includes(v as T)) ?? null;
  }
  if (typeof raw === "string" && allowed.includes(raw as T)) {
    return raw as T;
  }
  fail(state, `\`${path}\` must be one of ${allowed.join(", ")}`);
  return null;
}

export function parseOptionalEnum<T extends string>(
  raw: unknown,
  allowed: readonly T[],
  path: string,
  state: ParseState,
): T | null | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw === "string" && allowed.includes(raw as T)) {
    return raw as T;
  }
  fail(state, `\`${path}\` must be one of ${allowed.join(", ")}`);
  return null;
}

export function parseBindableBoolean(
  raw: unknown,
  path: string,
  state: ParseState,
): PluginUiBindable<boolean> | null | undefined {
  if (raw === undefined) return undefined;
  if (isRecord(raw) && Object.hasOwn(raw, "$bind")) {
    return parseBinding<boolean>(raw, path, state, (v) => typeof v === "boolean") ?? null;
  }
  if (typeof raw === "boolean") return raw;
  fail(state, `\`${path}\` must be a boolean or binding`);
  return null;
}

export function isScalar(value: unknown): value is PluginUiScalar {
  return (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

export function parseBindableParams(
  raw: unknown,
  path: string,
  state: ParseState,
): Record<string, PluginUiBindable<PluginUiScalar>> | null | undefined {
  if (raw === undefined) return undefined;
  if (!isRecord(raw)) {
    fail(state, `\`${path}\` must be an object`);
    return null;
  }
  const entries = Object.entries(raw);
  if (entries.length > PLUGIN_UI_LIMITS.maxActionParams) {
    fail(state, `\`${path}\` must have at most ${PLUGIN_UI_LIMITS.maxActionParams} params`);
    return null;
  }
  const result: Record<string, PluginUiBindable<PluginUiScalar>> = {};
  for (const [key, val] of entries) {
    if (!isContributionId(key)) {
      fail(state, `\`${path}.${key}\` key is invalid`);
      return null;
    }
    if (isRecord(val) && Object.hasOwn(val, "$bind")) {
      const bound = parseBinding<PluginUiScalar>(val, `${path}.${key}`, state, isScalar);
      if (!bound) return null;
      result[key] = bound;
    } else if (isScalar(val)) {
      if (typeof val === "string" && val.length > PLUGIN_UI_LIMITS.maxTextChars) {
        fail(state, `\`${path}.${key}\` exceeds ${PLUGIN_UI_LIMITS.maxTextChars} chars`);
        return null;
      }
      result[key] = val;
    } else {
      fail(state, `\`${path}.${key}\` must be a scalar or binding`);
      return null;
    }
  }
  return result;
}

export function parseOpenSurfaceIntent(
  raw: unknown,
  path: string,
  state: ParseState,
): PluginUiOpenSurfaceIntent | null | undefined {
  if (raw === undefined) return undefined;
  if (!isRecord(raw)) {
    fail(state, `\`${path}\` must be an object`);
    return null;
  }
  const surfaceId = typeof raw.surfaceId === "string" ? raw.surfaceId.trim() : "";
  if (!isContributionId(surfaceId)) {
    fail(state, `\`${path}.surfaceId\` must be a valid contribution id`);
    return null;
  }
  const params = parseBindableParams(raw.params, `${path}.params`, state);
  if (params === null) return null;
  return { surfaceId, ...(params ? { params } : {}) };
}

export function parseFormFields(
  raw: unknown,
  path: string,
  state: ParseState,
): PluginUiFormField[] | null {
  if (!Array.isArray(raw) || raw.length > PLUGIN_UI_LIMITS.maxFormFields) {
    fail(state, `\`${path}.fields\` must be an array of at most ${PLUGIN_UI_LIMITS.maxFormFields} fields`);
    return null;
  }
  const fields: PluginUiFormField[] = [];
  for (const [index, value] of raw.entries()) {
    if (!isRecord(value)) {
      fail(state, `\`${path}.fields[${index}]\` must be an object`);
      return null;
    }
    const id = typeof value.id === "string" ? value.id.trim() : "";
    if (!isContributionId(id)) {
      fail(state, `\`${path}.fields[${index}].id\` must be a stable id`);
      return null;
    }
    const title = parseLocalizedText(value.title, PLUGIN_UI_LIMITS.maxTitleChars, `\`${path}.fields[${index}].title\``, state, false);
    if (!title) return null;
    if (value.type !== undefined && !(FIELD_TYPES as readonly unknown[]).includes(value.type)) {
      fail(state, `\`${path}.fields[${index}].type\` must be one of ${FIELD_TYPES.join(", ")}`);
      return null;
    }
    const placeholder =
      value.placeholder !== undefined
        ? parseLocalizedText(value.placeholder, PLUGIN_UI_LIMITS.maxTitleChars, `\`${path}.fields[${index}].placeholder\``, state, false)
        : undefined;
    if (placeholder === null) return null;
    fields.push({
      id,
      title,
      ...(value.type !== undefined ? { type: value.type as (typeof FIELD_TYPES)[number] } : {}),
      ...(placeholder ? { placeholder } : {}),
      ...(value.defaultValue !== undefined && isScalar(value.defaultValue) && value.defaultValue !== null
        ? { defaultValue: value.defaultValue }
        : {}),
    });
  }
  return fields;
}
