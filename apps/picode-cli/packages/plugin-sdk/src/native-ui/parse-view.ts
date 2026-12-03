import { isContributionId, isRecord } from "../validation.js";
import { collectPluginUiComposerContextActions } from "./composer-context.js";
import {
  BUTTON_SIZES,
  BUTTON_TONES,
  COLLAPSIBLE_VARIANTS,
  COMPOSER_CONTEXT_SLOTS,
  GAP_SIZES,
  ICON_NAMES,
  LAYOUT_ALIGNS,
  LAYOUT_DENSITIES,
  LAYOUT_JUSTIFIES,
  LIST_DIRECTIONS,
  LIST_GAP_SIZES,
  parseBindableBoolean,
  parseBindableParams,
  parseBindableText,
  parseBinding,
  parseFormFields,
  parseLocalizedText,
  parseOpenSurfaceIntent,
  parseOptionalEnum,
  parseSessionInputSubmit,
} from "./parse-view-helpers.js";
import {
  parseIconNode,
  parseLogNode,
  parseStatusOrBadgeNode,
  parseStepGlyphNode,
  parseTextNode,
} from "./parse-view-leaf.js";
import {
  PLUGIN_UI_NODE_TYPES,
  type PluginUiLocalizedText,
  type PluginUiNode,
} from "./wire.js";
import { boundedText, fail, PLUGIN_UI_LIMITS, type ParseState } from "./parse-state.js";

interface NodeContext {
  counter: { count: number };
  depth: number;
  path: string;
  state: ParseState;
}

function containsInteractiveDescendant(node: PluginUiNode): boolean {
  if (node.type === "button" || node.type === "form" || node.type === "collapsible") return true;
  if (node.type === "row") {
    if (node.action || node.openSurface) return true;
    return node.children.some(containsInteractiveDescendant);
  }
  if (node.type === "column") return node.children.some(containsInteractiveDescendant);
  if (node.type === "list") {
    if (node.items?.some(containsInteractiveDescendant)) return true;
    return node.template ? containsInteractiveDescendant(node.template) : false;
  }
  return false;
}

function parseNode(raw: unknown, context: NodeContext): PluginUiNode | null {
  const { state, path, depth } = context;
  if (depth > PLUGIN_UI_LIMITS.maxDepth) {
    fail(state, `\`${path}\` must be at most ${PLUGIN_UI_LIMITS.maxDepth} levels deep`);
    return null;
  }
  context.counter.count += 1;
  if (context.counter.count > PLUGIN_UI_LIMITS.maxNodes) {
    fail(state, `\`${path}\` must contain at most ${PLUGIN_UI_LIMITS.maxNodes} nodes`);
    return null;
  }
  if (!isRecord(raw)) {
    fail(state, `\`${path}\` node must be an object`);
    return null;
  }
  if (typeof raw.type !== "string" || !(PLUGIN_UI_NODE_TYPES as readonly string[]).includes(raw.type)) {
    fail(state, `\`${path}.type\` must be one of ${PLUGIN_UI_NODE_TYPES.join(", ")}`);
    return null;
  }
  if (raw.adds !== undefined && raw.type !== "button") {
    fail(state, `\`${path}.adds\` is only supported on buttons`);
    return null;
  }
  const when = parseBinding<boolean>(raw.when, `${path}.when`, state, (v) => typeof v === "boolean");
  if (when === null) return null;
  const cond = when ? { when } : {};

  switch (raw.type) {
    case "text":
      return parseTextNode(raw, path, state, cond);
    case "status":
    case "badge":
      return parseStatusOrBadgeNode(raw, path, state, cond);
    case "icon":
      return parseIconNode(raw, path, state, cond);
    case "stepGlyph":
      return parseStepGlyphNode(raw, path, state, cond);
    case "collapsible": {
      const variant = parseOptionalEnum(raw.variant, COLLAPSIBLE_VARIANTS, `${path}.variant`, state);
      if (variant === null) return null;
      if (raw.defaultOpen !== undefined && typeof raw.defaultOpen !== "boolean") {
        fail(state, `\`${path}.defaultOpen\` must be a boolean`);
        return null;
      }
      const persistKey =
        raw.persistKey !== undefined
          ? boundedText(raw.persistKey, 128, `${path}.persistKey`, state)
          : undefined;
      if (persistKey === null) return null;
      const header = parseNode(raw.header, { ...context, depth: depth + 1, path: `${path}.header` });
      if (!header) return null;
      if (containsInteractiveDescendant(header)) {
        fail(state, `\`${path}.header\` cannot contain interactive nodes (button, form, collapsible, or clickable row)`);
        return null;
      }
      const body = parseNode(raw.body, { ...context, depth: depth + 1, path: `${path}.body` });
      if (!body) return null;
      return {
        ...cond,
        type: "collapsible",
        ...(variant !== undefined ? { variant } : {}),
        ...(typeof raw.defaultOpen === "boolean" ? { defaultOpen: raw.defaultOpen } : {}),
        ...(persistKey !== undefined ? { persistKey } : {}),
        header,
        body,
      };
    }
    case "row":
    case "column": {
      if (!Array.isArray(raw.children) || raw.children.length > PLUGIN_UI_LIMITS.maxListItems) {
        fail(state, `\`${path}.children\` must be an array of at most ${PLUGIN_UI_LIMITS.maxListItems} items`);
        return null;
      }
      const gap = parseOptionalEnum(raw.gap, GAP_SIZES, `${path}.gap`, state);
      if (gap === null) return null;
      const justify = parseOptionalEnum(raw.justify, LAYOUT_JUSTIFIES, `${path}.justify`, state);
      if (justify === null) return null;
      const align = parseOptionalEnum(raw.align, LAYOUT_ALIGNS, `${path}.align`, state);
      if (align === null) return null;
      const density = parseOptionalEnum(raw.density, LAYOUT_DENSITIES, `${path}.density`, state);
      if (density === null) return null;
      if (raw.grow !== undefined && typeof raw.grow !== "boolean") {
        fail(state, `\`${path}.grow\` must be a boolean`);
        return null;
      }
      if (raw.type === "row" && raw.wrap !== undefined && typeof raw.wrap !== "boolean") {
        fail(state, `\`${path}.wrap\` must be a boolean`);
        return null;
      }
      let rowInteractive: Partial<
        Pick<
          Extract<PluginUiNode, { type: "row" }>,
          "action" | "openSurface" | "params"
        >
      > = {};
      if (raw.type === "row") {
        const action = typeof raw.action === "string" ? raw.action.trim() : "";
        if (raw.action !== undefined && !state.declaredActions.has(action)) {
          fail(state, `\`${path}.action\` references unknown action "${action}"`);
          return null;
        }
        const openSurface = parseOpenSurfaceIntent(raw.openSurface, `${path}.openSurface`, state);
        if (openSurface === null) return null;
        const params = parseBindableParams(raw.params, `${path}.params`, state);
        if (params === null) return null;
        rowInteractive = {
          ...(action ? { action } : {}),
          ...(openSurface ? { openSurface } : {}),
          ...(params ? { params } : {}),
        };
      }
      const children: PluginUiNode[] = [];
      for (const [index, child] of raw.children.entries()) {
        const node = parseNode(child, { ...context, depth: depth + 1, path: `${path}.children[${index}]` });
        if (!node) return null;
        children.push(node);
      }
      const sharedLayout = {
        ...cond,
        children,
        ...(gap !== undefined ? { gap } : {}),
        ...(justify !== undefined ? { justify } : {}),
        ...(align !== undefined ? { align } : {}),
        ...(density !== undefined ? { density } : {}),
        ...(typeof raw.grow === "boolean" ? { grow: raw.grow } : {}),
      };
      if (raw.type === "row") {
        return {
          ...sharedLayout,
          ...rowInteractive,
          type: "row",
          ...(typeof raw.wrap === "boolean" ? { wrap: raw.wrap } : {}),
        };
      }
      return { ...sharedLayout, type: "column" };
    }
    case "list": {
      const listGap = parseOptionalEnum(raw.gap, LIST_GAP_SIZES, `${path}.gap`, state);
      if (listGap === null) return null;
      const direction = parseOptionalEnum(raw.direction, LIST_DIRECTIONS, `${path}.direction`, state);
      if (direction === null) return null;
      if (raw.wrap !== undefined && typeof raw.wrap !== "boolean") {
        fail(state, `\`${path}.wrap\` must be a boolean`);
        return null;
      }
      const listLayoutExtra = {
        ...(listGap !== undefined ? { gap: listGap } : {}),
        ...(direction !== undefined ? { direction } : {}),
        ...(typeof raw.wrap === "boolean" ? { wrap: raw.wrap } : {}),
      };
      if (raw.each !== undefined) {
        const each = parseBinding<unknown[]>(raw.each, `${path}.each`, state, Array.isArray);
        if (!each) return null;
        if (!raw.template) {
          fail(state, `\`${path}.template\` is required when \`each\` is set`);
          return null;
        }
        const template = parseNode(raw.template, { ...context, depth: depth + 1, path: `${path}.template` });
        if (!template) return null;
        const itemAs = raw.itemAs !== undefined ? boundedText(raw.itemAs, 32, `${path}.itemAs`, state) : undefined;
        if (itemAs === null) return null;
        const emptyText =
          raw.emptyText !== undefined
            ? parseLocalizedText(raw.emptyText, PLUGIN_UI_LIMITS.maxTitleChars, `${path}.emptyText`, state, false)
            : undefined;
        if (emptyText === null) return null;
        return {
          ...cond,
          each,
          template,
          type: "list",
          ...listLayoutExtra,
          ...(itemAs ? { itemAs } : {}),
          ...(emptyText ? { emptyText } : {}),
        };
      }
      if (!Array.isArray(raw.items) || raw.items.length > PLUGIN_UI_LIMITS.maxListItems) {
        fail(state, `\`${path}.items\` must be an array of at most ${PLUGIN_UI_LIMITS.maxListItems} items`);
        return null;
      }
      const items: PluginUiNode[] = [];
      for (const [index, item] of raw.items.entries()) {
        const node = parseNode(item, { ...context, depth: depth + 1, path: `${path}.items[${index}]` });
        if (!node) return null;
        items.push(node);
      }
      return { ...cond, items, type: "list", ...listLayoutExtra };
    }
    case "table": {
      if (!Array.isArray(raw.columns) || raw.columns.length === 0 || raw.columns.length > PLUGIN_UI_LIMITS.maxTableColumns) {
        fail(state, `\`${path}.columns\` must be a non-empty array of at most ${PLUGIN_UI_LIMITS.maxTableColumns} columns`);
        return null;
      }
      const columns: PluginUiLocalizedText[] = [];
      for (const [index, value] of raw.columns.entries()) {
        const column = parseLocalizedText(value, PLUGIN_UI_LIMITS.maxTextChars, `\`${path}.columns[${index}]\``, state, false);
        if (!column) return null;
        columns.push(column);
      }
      if (isRecord(raw.rows) && Object.hasOwn(raw.rows, "$bind")) {
        const rows = parseBinding<string[][]>(raw.rows, `${path}.rows`, state, Array.isArray);
        return rows ? { ...cond, columns, rows, type: "table" } : null;
      }
      if (!Array.isArray(raw.rows) || raw.rows.length > PLUGIN_UI_LIMITS.maxTableRows) {
        fail(state, `\`${path}.rows\` must be an array of at most ${PLUGIN_UI_LIMITS.maxTableRows} rows or binding`);
        return null;
      }
      const rows: string[][] = [];
      for (const [rowIndex, row] of raw.rows.entries()) {
        if (!Array.isArray(row) || row.length !== columns.length) {
          fail(state, `\`${path}.rows[${rowIndex}]\` must match the column count`);
          return null;
        }
        const cells: string[] = [];
        for (const [cellIndex, cell] of row.entries()) {
          const text = boundedText(cell, PLUGIN_UI_LIMITS.maxTextChars, `\`${path}.rows[${rowIndex}][${cellIndex}]\``, state);
          if (text === null) return null;
          cells.push(text);
        }
        rows.push(cells);
      }
      return { ...cond, columns, rows, type: "table" };
    }
    case "log":
      return parseLogNode(raw, path, state, cond);
    case "form": {
      const fields = parseFormFields(raw.fields, path, state);
      if (!fields) return null;
      const submitAction = typeof raw.submitAction === "string" ? raw.submitAction.trim() : "";
      if (!state.declaredActions.has(submitAction)) {
        fail(state, `\`${path}.submitAction\` references unknown action "${submitAction}"`);
        return null;
      }
      const submitTitle =
        raw.submitTitle !== undefined
          ? parseLocalizedText(raw.submitTitle, PLUGIN_UI_LIMITS.maxTitleChars, `${path}.submitTitle`, state, false)
          : undefined;
      if (submitTitle === null) return null;
      const cancelTitle =
        raw.cancelTitle === undefined
          ? undefined
          : parseLocalizedText(raw.cancelTitle, PLUGIN_UI_LIMITS.maxTitleChars, `${path}.cancelTitle`, state, false);
      if (cancelTitle === null) return null;
      const titles = { ...(submitTitle ? { submitTitle } : {}), ...(cancelTitle ? { cancelTitle } : {}) };
      const submits = parseSessionInputSubmit(raw, path, state);
      if (submits === null) return null;
      if (submits === undefined) {
        if (raw.textField !== undefined) {
          fail(state, `\`${path}.textField\` requires \`submits: "session-input"\``);
          return null;
        }
        return { ...cond, ...titles, fields, submitAction, type: "form" };
      }
      const textFieldId = typeof raw.textField === "string" ? raw.textField.trim() : "";
      const textField = fields.find((field) => field.id === textFieldId);
      if (!textField || (textField.type ?? "text") !== "text") {
        fail(state, `\`${path}.textField\` must reference a declared text field`);
        return null;
      }
      return { ...cond, ...titles, fields, submitAction, submits, textField: textField.id, type: "form" };
    }
    case "button": {
      const title = parseBindableText(raw.title, PLUGIN_UI_LIMITS.maxTitleChars, `\`${path}.title\``, state);
      if (!title) return null;
      const action = typeof raw.action === "string" ? raw.action.trim() : "";
      const openSurface = parseOpenSurfaceIntent(raw.openSurface, `${path}.openSurface`, state);
      if (openSurface === null) return null;
      if ((!openSurface && !state.declaredActions.has(action)) || (action && openSurface && !state.declaredActions.has(action))) {
        fail(state, `\`${path}.action\` references unknown action "${action}"`);
        return null;
      }
      const tone = parseOptionalEnum(raw.tone, BUTTON_TONES, `${path}.tone`, state);
      if (tone === null) return null;
      const active = parseBindableBoolean(raw.active, `${path}.active`, state);
      if (active === null) return null;
      const size = parseOptionalEnum(raw.size, BUTTON_SIZES, `${path}.size`, state);
      if (size === null) return null;
      const icon = parseOptionalEnum(raw.icon, ICON_NAMES, `${path}.icon`, state);
      if (icon === null) return null;
      const disabled = parseBindableBoolean(raw.disabled, `${path}.disabled`, state);
      if (disabled === null) return null;
      const params = parseBindableParams(raw.params, `${path}.params`, state);
      if (params === null) return null;
      const submits = parseSessionInputSubmit(raw, path, state);
      if (submits === null) return null;
      const extra = {
        ...cond,
        ...(tone !== undefined ? { tone } : {}),
        ...(active !== undefined ? { active } : {}),
        ...(size !== undefined ? { size } : {}),
        ...(icon !== undefined ? { icon } : {}),
        ...(disabled !== undefined ? { disabled } : {}),
        ...(params ? { params } : {}),
        ...(openSurface ? { openSurface } : {}),
      };
      if (raw.adds !== undefined) {
        if (raw.adds !== "composer-context" || submits !== undefined) {
          fail(state, `\`${path}.adds\` must be "composer-context" and cannot be combined with \`submits\``);
          return null;
        }
        const text = boundedText(raw.text, PLUGIN_UI_LIMITS.maxTextChars, `\`${path}.text\``, state);
        return text ? { ...extra, action, adds: raw.adds, text, title, type: "button" } : null;
      }
      if (submits === undefined) {
        if (raw.text !== undefined) {
          fail(state, `\`${path}.text\` requires \`submits: "session-input"\``);
          return null;
        }
        return { ...extra, action: action || openSurface!.surfaceId, title, type: "button" };
      }
      const text = boundedText(raw.text, PLUGIN_UI_LIMITS.maxTextChars, `\`${path}.text\``, state);
      return text ? { ...extra, action, submits, text, title, type: "button" } : null;
    }
    default:
      fail(state, `\`${path}.type\` must be one of ${PLUGIN_UI_NODE_TYPES.join(", ")}`);
      return null;
  }
}

export function parsePluginUiView(raw: unknown, actionIds: readonly string[]): PluginUiNode | null {
  if (actionIds.length > PLUGIN_UI_LIMITS.maxActions || !actionIds.every(isContributionId)) return null;
  const declaredActions = new Set(actionIds);
  if (declaredActions.size !== actionIds.length) return null;
  return parseViewNode(raw, "view", { declaredActions, issues: [], writeCapabilities: new Set() });
}

export function parseViewNode(
  raw: unknown,
  path: string,
  state: ParseState,
  manifestSlot?: string,
): PluginUiNode | null {
  const view = parseNode(raw, { counter: { count: 0 }, depth: 1, path, state });
  if (!view) return null;
  const { conflictingActionId, localActions } = collectPluginUiComposerContextActions(view);
  if (localActions.size > 0 && manifestSlot !== undefined && !COMPOSER_CONTEXT_SLOTS.has(manifestSlot)) {
    fail(state, `\`${path}\` supports composer context only in composer action/toolbar slots`);
    return null;
  }
  if (conflictingActionId !== undefined) {
    fail(state, `\`${path}\` has conflicting composer context routes for action "${conflictingActionId}"`);
    return null;
  }
  return view;
}
