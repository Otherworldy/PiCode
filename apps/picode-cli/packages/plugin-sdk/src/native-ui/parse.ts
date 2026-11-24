import type { PluginUiContribution } from "../contract.js";
import { CONTRIBUTION_PATH_MAX_CHARS, isContributionId, isRecord } from "../validation.js";
import {
  getPluginUiCapability,
  getPluginUiEvent,
  getPluginUiSlot,
  PLUGIN_UI_PLATFORM_SELECT_FILE_CAPABILITY,
  PLUGIN_UI_PLATFORM_OPEN_WORKSPACE_FILE_CAPABILITY,
  PLUGIN_UI_RENDERER_KINDS,
  PLUGIN_UI_SESSION_MENU_OPEN_DETAILS,
  PLUGIN_UI_SCOPE_KINDS,
  type PluginUiRendererKind,
  type PluginUiScopeKind,
} from "./catalog.js";
import { parseNavigationPageId } from "./parse-navigation.js";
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
/** 胶囊入口扩展点：`bodyContributionId` 只在这里合法。 */
const CAPSULE_ENTRY_SLOT = "session.capsule.entry";

export interface PluginUiParseInput {
  /** 清单条目原文；`id`、`kind`、`version`、`required` 已由通用校验处理。 */
  raw: Record<string, unknown>;
  /** 清单声明的 `kind: "ui"` 版本。 */
  declaredVersion: number;
  /** 宿主当前识别的 `kind: "ui"` 版本。 */
  hostVersion: number;
}

export interface PluginUiParseResult {
  contribution: PluginUiContribution | null;
  issues: PluginUiIssue[];
}

export function parsePluginUiContribution(input: PluginUiParseInput): PluginUiParseResult {
  const state: ParseState = {
    declaredActions: new Set(),
    issues: [],
    writeCapabilities: new Set(),
  };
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

  if (raw.menuAction !== undefined || (Array.isArray(raw.capabilities) &&
    raw.capabilities.some((value) => typeof value === "string" && value.trim() === PLUGIN_UI_SESSION_MENU_OPEN_DETAILS))) {
    const action = raw.menuAction;
    if (
      slot.id !== "session.menu" || input.declaredVersion !== 1 || input.hostVersion < 1 ||
      raw.renderer !== "native" || !isRecord(action) || action.version !== 1 ||
      action.kind !== "open-own-installed-details" ||
      Object.keys(action).some((key) => !["version", "kind", "title"].includes(key)) ||
      !Array.isArray(raw.capabilities) || raw.capabilities.length !== 1 ||
      raw.capabilities[0] !== PLUGIN_UI_SESSION_MENU_OPEN_DETAILS ||
      Object.keys(raw).some((key) => !["id", "kind", "version", "required", "slot", "scope", "renderer", "capabilities", "menuAction"].includes(key))
    ) {
      fail(state, "Invalid static session.menu declaration");
      return { contribution: null, issues: state.issues };
    }
    const title = boundedText(action.title, PLUGIN_UI_LIMITS.maxTitleChars, "`menuAction.title`", state);
    return {
      issues: state.issues,
      contribution: title ? {
        kind: "ui", id: typeof raw.id === "string" ? raw.id : "", version: 1,
        required: raw.required !== false, slot: slot.id, scope,
        menuAction: { kind: action.kind, version: 1, title },
        capabilities: [PLUGIN_UI_SESSION_MENU_OPEN_DETAILS], actions: [], subscriptions: [],
      } : null,
    };
  }

  const capabilities = parseCapabilities(raw.capabilities, slot.id, scope, state);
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
      fail(state, `\`renderer\` "${renderer}" is not allowed in slot "${slot.id}"`);
      return { contribution: null, issues: state.issues };
    }
    primaryRenderer = renderer;
    const declaration = parseRendererDeclaration({
      renderer,
      raw,
      path: "",
      slot: slot.id,
      slotRenderers: slot.renderers,
      state,
    });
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
    fallback =
      parseRendererDeclaration({
        renderer,
        raw: raw.fallback,
        path: "fallback.",
        slot: slot.id,
        slotRenderers: slot.renderers,
        state,
      }) ?? undefined;
    if (!fallback) return { contribution: null, issues: state.issues };
  }

  if (!versionSupported) {
    if (!fallback) {
      fail(
        state,
        `explicit \`fallback\` is required when \`version\` ${input.declaredVersion} is newer than host ${input.hostVersion}`,
        "plugin_contribution_unsupported_version",
      );
      return { contribution: null, issues: state.issues };
    }
    warn(
      state,
      `ui v${input.declaredVersion} is newer than host v${input.hostVersion}; only the declared fallback is used`,
      "plugin_contribution_unsupported_version",
    );
  }

  const title =
    raw.title === undefined
      ? null
      : boundedText(raw.title, PLUGIN_UI_LIMITS.maxTitleChars, "`title`", state);
  const runner =
    raw.runner === undefined
      ? null
      : boundedText(raw.runner, CONTRIBUTION_PATH_MAX_CHARS, "`runner`", state);
  if (runner && !isRunnerEntry(runner)) {
    fail(state, "`runner` must be a plugin-relative `.mjs` path without `.` or `..` segments");
  }
  // 胶囊入口到正文的绑定只属于 `session.capsule.entry`：其它扩展点声明该字段按整条非法拒绝，
  // 不做“忽略字段继续用”的降级。引用目标（同一清单内的正文贡献）由清单级后置校验裁决。
  const bodyContributionId =
    raw.bodyContributionId === undefined
      ? null
      : typeof raw.bodyContributionId === "string"
        ? raw.bodyContributionId.trim()
        : "";
  if (raw.bodyContributionId !== undefined) {
    if (slot.id !== CAPSULE_ENTRY_SLOT) {
      fail(state, '`bodyContributionId` is only allowed in slot "session.capsule.entry"');
    } else if (!isContributionId(bodyContributionId ?? "")) {
      fail(state, "`bodyContributionId` must match [A-Za-z0-9][A-Za-z0-9_.-]{0,63}");
    }
  }
  const pageContributionId = parseNavigationPageId(raw.pageContributionId, slot.id, state);
  if (hasErrors(state)) return { contribution: null, issues: state.issues };

  return {
    contribution: {
      ...(primary ? { primary } : {}),
      ...(fallback ? { fallback } : {}),
      actions,
      ...(bodyContributionId ? { bodyContributionId } : {}),
      capabilities,
      id: typeof raw.id === "string" ? raw.id : "",
      kind: "ui",
      ...(pageContributionId ? { pageContributionId } : {}),
      required: raw.required !== false,
      ...(runner ? { runner } : {}),
      scope,
      slot: slot.id,
      subscriptions,
      ...(title ? { title } : {}),
      version: input.declaredVersion,
    },
    issues: state.issues,
  };
}

/**
 * 能力声明的作用域通常必须与贡献作用域一致。例外只给两处：
 * - `session.row`：它挂在一条具体会话行上，工作区作用域的声明可以携带会话作用域能力（例如
 *   `session.rename`），执行时由 Host 用该行的会话作用域绑定复核；别的槽位不借用这条规则。
 * - `app.page` 可声明工作区文件选择与受控打开；只允许这两个独立能力跨到工作区作用域。
 */
function acceptsCapabilityScope(input: {
  capabilityId: string;
  capabilityScope: PluginUiScopeKind;
  entryScope: PluginUiScopeKind;
  slot: string;
}): boolean {
  if (input.capabilityScope === input.entryScope) return true;
  if (
    input.slot === "app.page" &&
    input.entryScope === "app" &&
    (input.capabilityId === PLUGIN_UI_PLATFORM_SELECT_FILE_CAPABILITY ||
      input.capabilityId === PLUGIN_UI_PLATFORM_OPEN_WORKSPACE_FILE_CAPABILITY)
  ) {
    return true;
  }
  return (
    input.slot === "session.row" &&
    input.entryScope === "workspace" &&
    input.capabilityScope === "session"
  );
}

function parseCapabilities(
  raw: unknown,
  slot: string,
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
    if (
      !acceptsCapabilityScope({
        capabilityId: id,
        capabilityScope: capability.scope,
        entryScope: scope,
        slot,
      })
    ) {
      fail(state, `capability "${id}" is not scoped to "${scope}"`);
      continue;
    }
    if (ids.includes(id)) continue;
    ids.push(id);
    if (capability.access === "write") state.writeCapabilities.add(id);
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
    fail(
      state,
      `\`subscriptions\` must contain at most ${PLUGIN_UI_LIMITS.maxSubscriptions} items`,
    );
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

function parseActions(
  raw: unknown,
  capabilities: readonly string[],
  state: ParseState,
): PluginUiActionDeclaration[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    fail(state, "`actions` must be an array");
    return [];
  }
  if (raw.length > PLUGIN_UI_LIMITS.maxActions) {
    fail(state, `\`actions\` must contain at most ${PLUGIN_UI_LIMITS.maxActions} items`);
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
    const title = boundedText(
      value.title,
      PLUGIN_UI_LIMITS.maxTitleChars,
      `action "${id}" \`title\``,
      state,
    );
    if (!title) return;
    const access = value.access === "write" ? "write" : value.access === "read" ? "read" : null;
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
    if (access === "write" && writeRequired.length === 0) {
      fail(state, `write action "${id}" needs at least one write capability`);
      return;
    }
    state.declaredActions.add(id);
    actions.push({
      access,
      id,
      requires,
      title,
      ...(value.gesture === true ? { gesture: true } : {}),
    });
  });
  return actions;
}

function parseActionRequires(
  raw: unknown,
  actionId: string,
  capabilities: readonly string[],
  state: ParseState,
): string[] | null {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > ACTION_REQUIRES_MAX) {
    fail(
      state,
      `action "${actionId}" \`requires\` must be an array of at most ${ACTION_REQUIRES_MAX} ids`,
    );
    return null;
  }
  const ids: string[] = [];
  for (const value of raw) {
    const id = typeof value === "string" ? value.trim() : "";
    if (!capabilities.includes(id)) {
      fail(
        state,
        `action "${actionId}" requires capability "${id}" that the entry does not declare`,
      );
      return null;
    }
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

function parseRendererName(
  value: unknown,
  state: ParseState,
  path = "",
): PluginUiRendererKind | null {
  if (
    typeof value === "string" &&
    (PLUGIN_UI_RENDERER_KINDS as readonly string[]).includes(value)
  ) {
    return value as PluginUiRendererKind;
  }
  fail(state, `\`${path}renderer\` must be one of ${PLUGIN_UI_RENDERER_KINDS.join(", ")}`);
  return null;
}

function parseRendererDeclaration(input: {
  renderer: PluginUiRendererKind;
  raw: Record<string, unknown>;
  path: string;
  slot: string;
  slotRenderers: readonly PluginUiRendererKind[];
  state: ParseState;
}): PluginUiRendererDeclaration | null {
  const { raw, renderer, path, slot, slotRenderers, state } = input;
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
  return { page: { entry }, renderer: "page" };
}

function isRunnerEntry(value: string): boolean {
  if (!value.toLowerCase().endsWith(".mjs")) return false;
  // 入口跨平台解释必须一致：不接受盘符、反斜杠、控制字符或 Windows 路径别名。
  if (/[<>:"\\|?*\p{Cc}]/u.test(value)) return false;
  return value.split("/").every((part) => part.length > 0 && !/[. ]$/.test(part));
}

function isPageEntry(value: string): boolean {
  if (!value.toLowerCase().endsWith(".html")) return false;
  if (value.startsWith("/") || /^[A-Za-z]:/.test(value)) return false;
  return !value.includes("\\") && !value.includes("..");
}
