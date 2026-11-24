import { isContributionId, isRecord } from "../validation.js";
import { collectPluginUiComposerContextActions } from "./composer-context.js";
import {
  PLUGIN_UI_NODE_TYPES,
  PLUGIN_UI_SESSION_INPUT_SUBMIT,
  type PluginUiFormField,
  type PluginUiNode,
  type PluginUiSessionInputSubmit,
} from "./wire.js";
import { boundedText, fail, PLUGIN_UI_LIMITS, type ParseState } from "./parse-state.js";

const STATUS_TONES = ["neutral", "info", "warning", "danger"] as const;
const FIELD_TYPES = ["text", "number", "boolean"] as const;

interface NodeContext {
  /** 整棵声明树共享的节点计数。 */
  counter: { count: number };
  depth: number;
  path: string;
  state: ParseState;
}

/**
 * 输入路由标记：`undefined` 表示这个连接点仍走 runner；声明了就必须是已发布的
 * `session-input`，未知标记整树拒绝——不静默降级成两种语义之一。
 */
function parseSessionInputSubmit(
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
  if (
    typeof raw.type !== "string" ||
    !(PLUGIN_UI_NODE_TYPES as readonly string[]).includes(raw.type)
  ) {
    fail(state, `\`${path}.type\` must be one of ${PLUGIN_UI_NODE_TYPES.join(", ")}`);
    return null;
  }
  if (raw.adds !== undefined && raw.type !== "button") {
    fail(state, `\`${path}.adds\` is only supported on buttons`);
    return null;
  }
  switch (raw.type) {
    case "text": {
      const text = boundedText(raw.text, PLUGIN_UI_LIMITS.maxTextChars, `\`${path}.text\``, state);
      return text ? { text, type: "text" } : null;
    }
    case "status": {
      const label = boundedText(
        raw.label,
        PLUGIN_UI_LIMITS.maxTextChars,
        `\`${path}.label\``,
        state,
      );
      if (!label) return null;
      if (raw.tone !== undefined && !(STATUS_TONES as readonly unknown[]).includes(raw.tone)) {
        fail(state, `\`${path}.tone\` must be one of ${STATUS_TONES.join(", ")}`);
        return null;
      }
      return {
        label,
        type: "status",
        ...(raw.tone === undefined ? {} : { tone: raw.tone as (typeof STATUS_TONES)[number] }),
      };
    }
    case "list": {
      if (!Array.isArray(raw.items)) {
        fail(state, `\`${path}.items\` must be an array`);
        return null;
      }
      if (raw.items.length > PLUGIN_UI_LIMITS.maxListItems) {
        fail(
          state,
          `\`${path}.items\` must contain at most ${PLUGIN_UI_LIMITS.maxListItems} items`,
        );
        return null;
      }
      const items: PluginUiNode[] = [];
      for (const [index, item] of raw.items.entries()) {
        const node = parseNode(item, {
          ...context,
          depth: depth + 1,
          path: `${path}.items[${index}]`,
        });
        if (!node) return null;
        items.push(node);
      }
      return { items, type: "list" };
    }
    case "table": {
      if (!Array.isArray(raw.columns) || raw.columns.length === 0) {
        fail(state, `\`${path}.columns\` must be a non-empty array`);
        return null;
      }
      if (raw.columns.length > PLUGIN_UI_LIMITS.maxTableColumns) {
        fail(
          state,
          `\`${path}.columns\` must contain at most ${PLUGIN_UI_LIMITS.maxTableColumns} columns`,
        );
        return null;
      }
      const columns: string[] = [];
      for (const [index, value] of raw.columns.entries()) {
        const column = boundedText(
          value,
          PLUGIN_UI_LIMITS.maxTextChars,
          `\`${path}.columns[${index}]\``,
          state,
        );
        if (!column) return null;
        columns.push(column);
      }
      if (!Array.isArray(raw.rows) || raw.rows.length > PLUGIN_UI_LIMITS.maxTableRows) {
        fail(
          state,
          `\`${path}.rows\` must be an array of at most ${PLUGIN_UI_LIMITS.maxTableRows} rows`,
        );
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
          const text = boundedText(
            cell,
            PLUGIN_UI_LIMITS.maxTextChars,
            `\`${path}.rows[${rowIndex}][${cellIndex}]\``,
            state,
          );
          if (text === null) return null;
          cells.push(text);
        }
        rows.push(cells);
      }
      return { columns, rows, type: "table" };
    }
    case "log": {
      if (!Array.isArray(raw.lines) || raw.lines.length > PLUGIN_UI_LIMITS.maxLogLines) {
        fail(
          state,
          `\`${path}.lines\` must be an array of at most ${PLUGIN_UI_LIMITS.maxLogLines} lines`,
        );
        return null;
      }
      const lines: string[] = [];
      for (const [index, value] of raw.lines.entries()) {
        if (typeof value !== "string") {
          fail(state, `\`${path}.lines[${index}]\` must be a string`);
          return null;
        }
        lines.push(value);
      }
      return { lines, type: "log" };
    }
    case "form": {
      if (!Array.isArray(raw.fields) || raw.fields.length > PLUGIN_UI_LIMITS.maxFormFields) {
        fail(
          state,
          `\`${path}.fields\` must be an array of at most ${PLUGIN_UI_LIMITS.maxFormFields} fields`,
        );
        return null;
      }
      const fields: PluginUiFormField[] = [];
      for (const [index, value] of raw.fields.entries()) {
        if (!isRecord(value)) {
          fail(state, `\`${path}.fields[${index}]\` must be an object`);
          return null;
        }
        const id = typeof value.id === "string" ? value.id.trim() : "";
        if (!isContributionId(id)) {
          fail(state, `\`${path}.fields[${index}].id\` must be a stable id`);
          return null;
        }
        const title = boundedText(
          value.title,
          PLUGIN_UI_LIMITS.maxTitleChars,
          `\`${path}.fields[${index}].title\``,
          state,
        );
        if (!title) return null;
        if (value.type !== undefined && !(FIELD_TYPES as readonly unknown[]).includes(value.type)) {
          fail(state, `\`${path}.fields[${index}].type\` must be one of ${FIELD_TYPES.join(", ")}`);
          return null;
        }
        fields.push({
          id,
          title,
          ...(value.type === undefined ? {} : { type: value.type as (typeof FIELD_TYPES)[number] }),
        });
      }
      const submitAction = typeof raw.submitAction === "string" ? raw.submitAction.trim() : "";
      if (!state.declaredActions.has(submitAction)) {
        fail(state, `\`${path}.submitAction\` references unknown action "${submitAction}"`);
        return null;
      }
      const submits = parseSessionInputSubmit(raw, path, state);
      if (submits === null) return null;
      if (submits === undefined) {
        // 没声明输入路由却带正文来源：语义不成立，不把一个被静默丢弃的键当成声明。
        if (raw.textField !== undefined) {
          fail(state, `\`${path}.textField\` requires \`submits: "session-input"\``);
          return null;
        }
        return { fields, submitAction, type: "form" };
      }
      // 正文只能来自模块里已声明的 `text` 字段：数字/布尔字段不能当消息正文。
      const textFieldId = typeof raw.textField === "string" ? raw.textField.trim() : "";
      const textField = fields.find((field) => field.id === textFieldId);
      if (!textField) {
        fail(state, `\`${path}.textField\` must reference a declared field`);
        return null;
      }
      if ((textField.type ?? "text") !== "text") {
        fail(state, `\`${path}.textField\` must reference a text field`);
        return null;
      }
      return { fields, submitAction, submits, textField: textField.id, type: "form" };
    }
    case "button": {
      const title = boundedText(
        raw.title,
        PLUGIN_UI_LIMITS.maxTitleChars,
        `\`${path}.title\``,
        state,
      );
      if (!title) return null;
      const action = typeof raw.action === "string" ? raw.action.trim() : "";
      if (!state.declaredActions.has(action)) {
        fail(state, `\`${path}.action\` references unknown action "${action}"`);
        return null;
      }
      const submits = parseSessionInputSubmit(raw, path, state);
      if (submits === null) return null;
      if (raw.adds !== undefined) {
        if (raw.adds !== "composer-context" || submits !== undefined) {
          fail(state, `\`${path}.adds\` must be "composer-context" and cannot be combined with \`submits\``);
          return null;
        }
        const text = boundedText(raw.text, PLUGIN_UI_LIMITS.maxTextChars, `\`${path}.text\``, state);
        return text ? { action, adds: raw.adds, text, title, type: "button" } : null;
      }
      if (submits === undefined) {
        if (raw.text !== undefined) {
          fail(state, `\`${path}.text\` requires \`submits: "session-input"\``);
          return null;
        }
        return { action, title, type: "button" };
      }
      // 按钮没有用户输入：正文就是声明文案，受视图文本上限约束。
      const text = boundedText(raw.text, PLUGIN_UI_LIMITS.maxTextChars, `\`${path}.text\``, state);
      if (!text) return null;
      return { action, submits, text, title, type: "button" };
    }
    default:
      fail(state, `\`${path}.type\` must be one of ${PLUGIN_UI_NODE_TYPES.join(", ")}`);
      return null;
  }
}

/** Reuse manifest node limits at the transport boundary; these IDs are declarations, not grants. */
export function parsePluginUiView(raw: unknown, actionIds: readonly string[]): PluginUiNode | null {
  if (actionIds.length > PLUGIN_UI_LIMITS.maxActions || !actionIds.every(isContributionId))
    return null;
  const declaredActions = new Set(actionIds);
  if (declaredActions.size !== actionIds.length) return null;
  return parseViewNode(raw, "view", { declaredActions, issues: [], writeCapabilities: new Set() });
}

/** 整棵声明树共享节点计数的入口。 */
export function parseViewNode(
  raw: unknown,
  path: string,
  state: ParseState,
  manifestSlot?: string,
): PluginUiNode | null {
  const view = parseNode(raw, { counter: { count: 0 }, depth: 1, path, state });
  if (!view) return null;
  const { conflictingActionId, localActions } = collectPluginUiComposerContextActions(view);
  if (localActions.size > 0 && manifestSlot !== undefined && manifestSlot !== "session.composer.toolbar") {
    fail(state, `\`${path}\` supports composer context only in slot "session.composer.toolbar"`);
    return null;
  }
  // 渲染器按动作 ID 路由。同一 ID 混用会把其它控件的手势误投为本地追加。
  if (conflictingActionId !== undefined) {
    fail(state, `\`${path}\` has conflicting composer context routes for action "${conflictingActionId}"`);
    return null;
  }
  return view;
}
