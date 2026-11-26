import type { PluginUiContribution } from "../contract.js";
import { CONTRIBUTION_PATH_MAX_CHARS, isContributionId, isRecord } from "../validation.js";
import {
  getPluginUiCapability,
  getPluginUiEvent,
  getPluginUiSlot,
  PLUGIN_UI_PLATFORM_OPEN_WORKSPACE_FILE_CAPABILITY,
  PLUGIN_UI_PLATFORM_SELECT_FILE_CAPABILITY,
  PLUGIN_UI_PLATFORM_UNTRUSTED_HTML_PREVIEW_CAPABILITY,
  PLUGIN_UI_RENDERER_KINDS,
  PLUGIN_UI_SCOPE_KINDS,
  type PluginUiRendererKind,
  type PluginUiScopeKind,
} from "./catalog.js";
import {
  isPageEntry,
  isPreviewBridgeEntry,
  isPreviewBridgeInsideEntry,
  isRunnerEntry,
  parseBadge,
  parseI18nMap,
  parseIcon,
  parseShortcut,
  parseSurfaceId,
  parseTargetSurfaceId,
  parseToolNames,
} from "./parse-metadata.js";
import { parseViewNode } from "./parse-view.js";
import {
  boundedText,
  fail,
  hasErrors,
  isScopeKind,
  PLUGIN_UI_LIMITS,
  warn,
  type ParseState,
  type PluginUiIssue,
} from "./parse-state.js";
import type { PluginUiActionDeclaration, PluginUiRendererDeclaration } from "./wire.js";

export { PLUGIN_UI_LIMITS } from "./parse-state.js";
export type { PluginUiIssue } from "./parse-state.js";

const ACTION_REQUIRES_MAX = 8;
const SESSION_ROW_SLOTS = new Set(["session.menu", "session.row.badge"]);

export interface PluginUiParseInput {
  raw: Record<string, unknown>;
  declaredVersion: number;
  hostVersion: number;
}

export interface PluginUiParseResult {
  contribution: PluginUiContribution | null;
  issues: PluginUiIssue[];
}

export function parsePluginUiContribution(input: PluginUiParseInput): PluginUiParseResult {
  const state: ParseState = { declaredActions: new Set(), issues: [], writeCapabilities: new Set() };
  const raw = input.raw;
  const slotId = typeof raw.slot === "string" ? raw.slot.trim() : "";
  const slot = getPluginUiSlot(slotId);
  if (!slot) {
    fail(state, `unknown \`slot\` "${slotId}"`);
    return { contribution: null, issues: state.issues };
  }
  const scope = raw.scope;
  if (!isScopeKind(scope)) {
    fail(state, `\`scope\` must be one of ${PLUGIN_UI_SCOPE_KINDS.join(", ")}`);
    return { contribution: null, issues: state.issues };
  }
  if (!slot.scopes.includes(scope)) {
    fail(state, `\`scope\` "${scope}" is not allowed in slot "${slot.id}"`);
    return { contribution: null, issues: state.issues };
  }
  if (raw.backgroundProcessSnapshot !== undefined || raw.backgroundProcessSnapshotTransport !== undefined) {
    fail(state, "`backgroundProcessSnapshot` and `backgroundProcessSnapshotTransport` are retired");
    return { contribution: null, issues: state.issues };
  }

  const capabilities = parseCapabilities(raw.capabilities, slot.id, slot.container, raw.renderer, scope, state);
  const subscriptions = parseSubscriptions(raw.subscriptions, scope, state);
  const actions = parseActions(raw.actions, capabilities, state);
  if (hasErrors(state)) return { contribution: null, issues: state.issues };

  const versionSupported = input.declaredVersion <= input.hostVersion;
  let primary: PluginUiRendererDeclaration | undefined;
  let primaryRenderer: PluginUiRendererKind | undefined;
  if (versionSupported) {
    const renderer = parseRendererName(raw.renderer, state);
    if (!renderer) return { contribution: null, issues: state.issues };
    if (!slot.renderers.includes(renderer)) {
      fail(state, `\`renderer\` "${renderer}" is not allowed in slot "${slot.id}" (container "${slot.container}")`);
      return { contribution: null, issues: state.issues };
    }
    primaryRenderer = renderer;
    const declaration = parseRendererDeclaration({ capabilities, renderer, raw, path: "", slot: slot.id, slotRenderers: slot.renderers, state });
    if (!declaration) return { contribution: null, issues: state.issues };
    primary = declaration;
  }

  let fallback: PluginUiRendererDeclaration | undefined;
  if (raw.fallback !== undefined) {
    if (!isRecord(raw.fallback)) {
      fail(state, "`fallback` must be an object");
      return { contribution: null, issues: state.issues };
    }
    const renderer = parseRendererName(raw.fallback.renderer, state, "fallback.");
    if (!renderer) return { contribution: null, issues: state.issues };
    if (primaryRenderer === renderer) {
      fail(state, `\`fallback.renderer\` must differ from "${renderer}"`);
      return { contribution: null, issues: state.issues };
    }
    fallback = parseRendererDeclaration({ capabilities, renderer, raw: raw.fallback, path: "fallback.", slot: slot.id, slotRenderers: slot.renderers, state }) ?? undefined;
    if (!fallback) return { contribution: null, issues: state.issues };
  }

  if (!versionSupported) {
    if (!fallback) {
      fail(state, `explicit \`fallback\` is required when \`version\` ${input.declaredVersion} is newer than host ${input.hostVersion}`, "plugin_contribution_unsupported_version");
      return { contribution: null, issues: state.issues };
    }
    warn(state, `ui v${input.declaredVersion} is newer than host v${input.hostVersion}; only the declared fallback is used`, "plugin_contribution_unsupported_version");
  }

  const title = raw.title === undefined ? null : boundedText(raw.title, PLUGIN_UI_LIMITS.maxTitleChars, "`title`", state);
  const titleI18n = parseI18nMap(raw.titleI18n ?? raw.title_i18n, PLUGIN_UI_LIMITS.maxTitleChars, "titleI18n", state);
  const runner = raw.runner === undefined ? null : boundedText(raw.runner, CONTRIBUTION_PATH_MAX_CHARS, "`runner`", state);
  if (runner && !isRunnerEntry(runner)) {
    fail(state, "`runner` must be a plugin-relative `.mjs` path without `.` or `..` segments");
  }
  const hostSessionContext = raw.hostSessionContext === true;
  if (raw.hostSessionContext !== undefined && (raw.hostSessionContext !== true || scope !== "session" || !runner)) {
    fail(state, "`hostSessionContext` is only allowed as true on session-scoped UI contributions with a runner");
  }

  const icon = parseIcon(raw.icon, state);
  const badge = parseBadge(raw.badge, state);
  const shortcut = parseShortcut(raw.shortcut, slot.id, state);
  const targetSurfaceId = parseTargetSurfaceId(raw.targetSurfaceId, slot.container, state);
  const toolNames = parseToolNames(raw.toolNames, slot.id, state);
  const surfaceId = parseSurfaceId(raw.surfaceId, state);
  if (hasErrors(state)) return { contribution: null, issues: state.issues };

  return {
    contribution: {
      ...(primary ? { primary } : {}),
      ...(fallback ? { fallback } : {}),
      actions,
      capabilities,
      id: typeof raw.id === "string" ? raw.id : "",
      kind: "ui",
      required: raw.required !== false,
      ...(runner ? { runner } : {}),
      ...(hostSessionContext ? { hostSessionContext: true as const } : {}),
      ...(icon ? { icon } : {}),
      ...(badge !== undefined ? { badge } : {}),
      ...(shortcut ? { shortcut } : {}),
      ...(targetSurfaceId ? { targetSurfaceId } : {}),
      ...(toolNames ? { toolNames } : {}),
      ...(surfaceId ? { surfaceId } : {}),
      scope,
      slot: slot.id,
      subscriptions,
      ...(title ? { title } : {}),
      ...(titleI18n ? { titleI18n } : {}),
      version: input.declaredVersion,
    },
    issues: state.issues,
  };
}

function acceptsCapabilityScope(input: {
  capabilityId: string;
  capabilityScope: PluginUiScopeKind;
  entryScope: PluginUiScopeKind;
  slot: string;
  container: string;
  renderer: unknown;
}): boolean {
  if (input.capabilityScope === input.entryScope) return true;
  if (
    (input.container === "panel" || input.container === "section") &&
    input.renderer === "page" &&
    input.capabilityId === PLUGIN_UI_PLATFORM_UNTRUSTED_HTML_PREVIEW_CAPABILITY
  ) {
    return true;
  }
  if (
    (input.container === "panel" || input.container === "section") &&
    input.renderer === "page" &&
    input.entryScope === "app" &&
    (input.capabilityId === PLUGIN_UI_PLATFORM_SELECT_FILE_CAPABILITY ||
      input.capabilityId === PLUGIN_UI_PLATFORM_OPEN_WORKSPACE_FILE_CAPABILITY)
  ) {
    return true;
  }
  return SESSION_ROW_SLOTS.has(input.slot) && input.entryScope === "workspace" && input.capabilityScope === "session";
}

function parseCapabilities(
  raw: unknown,
  slot: string,
  container: string,
  renderer: unknown,
  scope: PluginUiScopeKind,
  state: ParseState,
): string[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    fail(state, "`capabilities` must be an array");
    return [];
  }
  if (raw.length > PLUGIN_UI_LIMITS.maxCapabilities) {
    fail(state, `\`capabilities\` must contain at most ${PLUGIN_UI_LIMITS.maxCapabilities} items`);
    return [];
  }
  const ids: string[] = [];
  for (const value of raw) {
    const id = typeof value === "string" ? value.trim() : "";
    const capability = getPluginUiCapability(id);
    if (!capability) {
      fail(state, `unknown capability "${id}"`);
      continue;
    }
    if (!acceptsCapabilityScope({ capabilityId: id, capabilityScope: capability.scope, container, entryScope: scope, renderer, slot })) {
      fail(state, `capability "${id}" is not scoped to "${scope}"`);
      continue;
    }
    if (!ids.includes(id)) {
      ids.push(id);
      if (capability.access === "write") state.writeCapabilities.add(id);
    }
  }
  return ids;
}

function parseSubscriptions(raw: unknown, scope: PluginUiScopeKind, state: ParseState): string[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    fail(state, "`subscriptions` must be an array");
    return [];
  }
  if (raw.length > PLUGIN_UI_LIMITS.maxSubscriptions) {
    fail(state, `\`subscriptions\` must contain at most ${PLUGIN_UI_LIMITS.maxSubscriptions} items`);
    return [];
  }
  const ids: string[] = [];
  for (const value of raw) {
    const id = typeof value === "string" ? value.trim() : "";
    const event = getPluginUiEvent(id);
    if (!event) {
      fail(state, `unknown event "${id}"`);
      continue;
    }
    if (event.scope !== scope) {
      fail(state, `event "${id}" is not scoped to "${scope}"`);
      continue;
    }
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

function parseActions(raw: unknown, capabilities: readonly string[], state: ParseState): PluginUiActionDeclaration[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > PLUGIN_UI_LIMITS.maxActions) {
    fail(state, `\`actions\` must be an array of at most ${PLUGIN_UI_LIMITS.maxActions} items`);
    return [];
  }
  const actions: PluginUiActionDeclaration[] = [];
  const seen = new Set<string>();
  raw.forEach((value, index) => {
    if (!isRecord(value)) {
      fail(state, `[${index}] action must be an object`);
      return;
    }
    const id = typeof value.id === "string" ? value.id.trim() : "";
    if (!isContributionId(id)) {
      fail(state, `[${index}] action \`id\` must match [A-Za-z0-9][A-Za-z0-9_.-]{0,63}`);
      return;
    }
    if (seen.has(id)) {
      fail(state, `duplicate action id "${id}"`);
      return;
    }
    seen.add(id);
    const title = value.title === undefined ? id : boundedText(value.title, PLUGIN_UI_LIMITS.maxTitleChars, `action "${id}" \`title\``, state);
    if (!title) return;
    const titleI18n = parseI18nMap(value.titleI18n ?? value.title_i18n, PLUGIN_UI_LIMITS.maxTitleChars, `action "${id}" titleI18n`, state);
    const access = value.access === undefined ? "write" : value.access === "write" ? "write" : value.access === "read" ? "read" : null;
    if (!access) {
      fail(state, `action "${id}" \`access\` must be "read" or "write"`);
      return;
    }
    const requires = parseActionRequires(value.requires, id, capabilities, state);
    if (!requires) return;
    const writeRequired = requires.filter((capability) => state.writeCapabilities.has(capability));
    if (access === "read" && writeRequired.length > 0) {
      fail(state, `read action "${id}" requires write capability "${writeRequired[0]}"`);
      return;
    }
    if (access === "write" && requires.length > 0 && writeRequired.length === 0) {
      fail(state, `write action "${id}" with host requires needs at least one write capability`);
      return;
    }
    state.declaredActions.add(id);
    actions.push({
      access,
      id,
      requires,
      title,
      ...(titleI18n ? { titleI18n } : {}),
      ...(value.gesture === true ? { gesture: true } : {}),
    });
  });
  return actions;
}

function parseActionRequires(raw: unknown, actionId: string, capabilities: readonly string[], state: ParseState): string[] | null {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > ACTION_REQUIRES_MAX) {
    fail(state, `action "${actionId}" \`requires\` must be an array of at most ${ACTION_REQUIRES_MAX} ids`);
    return null;
  }
  const ids: string[] = [];
  for (const value of raw) {
    const id = typeof value === "string" ? value.trim() : "";
    if (!capabilities.includes(id)) {
      fail(state, `action "${actionId}" requires capability "${id}" that the entry does not declare`);
      return null;
    }
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

function parseRendererName(value: unknown, state: ParseState, path = ""): PluginUiRendererKind | null {
  if (typeof value === "string" && (PLUGIN_UI_RENDERER_KINDS as readonly string[]).includes(value)) {
    return value as PluginUiRendererKind;
  }
  fail(state, `\`${path}renderer\` must be one of ${PLUGIN_UI_RENDERER_KINDS.join(", ")}`);
  return null;
}

function parseRendererDeclaration(input: {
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
