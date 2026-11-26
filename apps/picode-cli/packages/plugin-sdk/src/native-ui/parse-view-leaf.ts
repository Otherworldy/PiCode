import type { ParseState } from "./parse-state.js";
import { boundedText, fail, PLUGIN_UI_LIMITS } from "./parse-state.js";
import {
  ICON_NAMES,
  ICON_TONES,
  parseBindableEnum,
  parseBindableText,
  parseBinding,
  parseOptionalEnum,
  STATUS_TONES,
  TEXT_SIZES,
  TEXT_TONES,
  TEXT_WEIGHTS,
} from "./parse-view-helpers.js";
import type { PluginUiNode, PluginUiStateBinding } from "./wire.js";

type Cond = { when?: PluginUiStateBinding<boolean> };

export function parseTextNode(raw: Record<string, unknown>, path: string, state: ParseState, cond: Cond): PluginUiNode | null {
  const elapsedSince = parseBinding<number>(
    raw.elapsedSince,
    `${path}.elapsedSince`,
    state,
    (v) => typeof v === "number" && Number.isFinite(v),
  );
  if (elapsedSince === null) return null;
  const text =
    raw.text === undefined && elapsedSince
      ? ""
      : parseBindableText(raw.text, PLUGIN_UI_LIMITS.maxTextChars, `${path}.text`, state);
  if (text === null) return null;
  const tone = parseOptionalEnum(raw.tone, TEXT_TONES, `${path}.tone`, state);
  if (tone === null) return null;
  const size = parseOptionalEnum(raw.size, TEXT_SIZES, `${path}.size`, state);
  if (size === null) return null;
  const weight = parseOptionalEnum(raw.weight, TEXT_WEIGHTS, `${path}.weight`, state);
  if (weight === null) return null;
  let clamp: 1 | 2 | 3 | undefined;
  if (raw.clamp !== undefined) {
    if (raw.clamp !== 1 && raw.clamp !== 2 && raw.clamp !== 3) {
      fail(state, `\`${path}.clamp\` must be 1, 2, or 3`);
      return null;
    }
    clamp = raw.clamp;
  }
  return {
    ...cond,
    text,
    type: "text",
    ...(tone !== undefined ? { tone } : {}),
    ...(size !== undefined ? { size } : {}),
    ...(weight !== undefined ? { weight } : {}),
    ...(clamp !== undefined ? { clamp } : {}),
    ...(elapsedSince ? { elapsedSince } : {}),
  };
}

export function parseStatusOrBadgeNode(
  raw: Record<string, unknown>,
  path: string,
  state: ParseState,
  cond: Cond,
): PluginUiNode | null {
  const label = parseBindableText(raw.label, PLUGIN_UI_LIMITS.maxTextChars, `${path}.label`, state);
  if (!label) return null;
  const tone = parseBindableEnum(raw.tone, STATUS_TONES, `${path}.tone`, state);
  if (tone === null) return null;
  return { ...cond, label, type: raw.type as "status" | "badge", ...(tone !== undefined ? { tone } : {}) };
}

export function parseIconNode(raw: Record<string, unknown>, path: string, state: ParseState, cond: Cond): PluginUiNode | null {
  const name = parseBindableEnum(raw.name, ICON_NAMES, `${path}.name`, state);
  if (!name) {
    if (raw.name === undefined) fail(state, `\`${path}.name\` is required`);
    return null;
  }
  const tone = parseOptionalEnum(raw.tone, ICON_TONES, `${path}.tone`, state);
  if (tone === null) return null;
  return { ...cond, name, type: "icon", ...(tone !== undefined ? { tone } : {}) };
}

export function parseBoundedTextValue(value: unknown, maxChars: number, path: string, state: ParseState): string | null {
  return boundedText(value, maxChars, path, state);
}
