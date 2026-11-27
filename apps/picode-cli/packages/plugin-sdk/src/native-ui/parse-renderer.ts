import { isRecord } from "../validation.js";
import {
  PLUGIN_UI_PLATFORM_UNTRUSTED_HTML_PREVIEW_CAPABILITY,
  PLUGIN_UI_RENDERER_KINDS,
  type PluginUiRendererKind,
} from "./catalog.js";
import { isPageEntry, isPreviewBridgeEntry, isPreviewBridgeInsideEntry } from "./parse-metadata.js";
import { fail, type ParseState } from "./parse-state.js";
import { parseViewNode } from "./parse-view.js";
import type { PluginUiRendererDeclaration } from "./wire.js";

export function parseRendererName(
  value: unknown,
  state: ParseState,
  path = "",
): PluginUiRendererKind | null {
  if (typeof value === "string" && (PLUGIN_UI_RENDERER_KINDS as readonly string[]).includes(value)) {
    return value as PluginUiRendererKind;
  }
  fail(state, `\`${path}renderer\` must be one of ${PLUGIN_UI_RENDERER_KINDS.join(", ")}`);
  return null;
}

export function parseRendererDeclaration(input: {
  capabilities: readonly string[];
  renderer: PluginUiRendererKind;
  raw: Record<string, unknown>;
  path: string;
  slot: string;
  slotRenderers: readonly PluginUiRendererKind[];
  state: ParseState;
}): PluginUiRendererDeclaration | null {
  const { capabilities, raw, renderer, path, slot, slotRenderers, state } = input;
  if (!slotRenderers.includes(renderer)) {
    fail(state, `\`${path}renderer\` "${renderer}" is not allowed in this slot`);
    return null;
  }
  if (renderer === "native") {
    if (raw.page !== undefined) {
      fail(state, `\`${path}page\` is only allowed with renderer "page"`);
      return null;
    }
    if (raw.view === undefined) {
      fail(state, `\`${path}view\` is required for renderer "native"`);
      return null;
    }
    const node = parseViewNode(raw.view, `${path}view`, state, slot);
    return node ? { renderer: "native", view: node } : null;
  }
  if (raw.view !== undefined) {
    fail(state, `\`${path}view\` is only allowed with renderer "native"`);
    return null;
  }
  if (!isRecord(raw.page)) {
    fail(state, `\`${path}page\` must be an object with \`entry\``);
    return null;
  }
  const entry = typeof raw.page.entry === "string" ? raw.page.entry.trim() : "";
  if (!isPageEntry(entry)) {
    fail(state, `\`${path}page.entry\` must be a plugin-relative \`.html\` path without \`..\``);
    return null;
  }
  let previewBridge: string | undefined;
  if (raw.page.previewBridge !== undefined) {
    if (!capabilities.includes(PLUGIN_UI_PLATFORM_UNTRUSTED_HTML_PREVIEW_CAPABILITY)) {
      fail(
        state,
        `\`${path}page.previewBridge\` requires declaring capability "${PLUGIN_UI_PLATFORM_UNTRUSTED_HTML_PREVIEW_CAPABILITY}"`,
      );
      return null;
    }
    const candidate =
      typeof raw.page.previewBridge === "string" ? raw.page.previewBridge.trim() : "";
    if (!isPreviewBridgeEntry(candidate)) {
      fail(
        state,
        `\`${path}page.previewBridge\` must be a plugin-relative \`.js\` path without \`..\``,
      );
      return null;
    }
    if (!isPreviewBridgeInsideEntry(entry, candidate)) {
      fail(
        state,
        `\`${path}page.previewBridge\` must reside inside the directory of \`${path}page.entry\``,
      );
      return null;
    }
    previewBridge = candidate;
  }
  return { page: { entry, ...(previewBridge ? { previewBridge } : {}) }, renderer: "page" };
}
