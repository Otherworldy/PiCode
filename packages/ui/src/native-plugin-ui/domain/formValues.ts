import { isPluginUiFormSelectOption, type PluginUiFormSelectOption } from "@picode/plugin-sdk";
import type { NativePluginUiFormField, NativePluginUiFormValues } from "../contract.js";
import { resolveBindable, type PluginUiBindingScope } from "./binding.js";

type SelectField = Extract<NativePluginUiFormField, { type: "select" }>;

/**
 * 未提交的表单草稿属于当前客户端：文本/数字字段存字符串，布尔字段存布尔。
 * 草稿不进入任何 store，卸载即丢弃。
 */
export type NativePluginUiFormDraft = Record<string, string | boolean>;

export function readInitialFormDraft(
  fields: readonly NativePluginUiFormField[],
): NativePluginUiFormDraft {
  const draft: NativePluginUiFormDraft = {};
  for (const field of fields) {
    if (field.type !== "select") draft[field.id] = field.type === "boolean" ? false : "";
  }
  return draft;
}

export function setFormDraftValue(
  draft: NativePluginUiFormDraft,
  fieldId: string,
  value: string | boolean,
  fields: readonly NativePluginUiFormField[] = [],
): NativePluginUiFormDraft {
  const next = { ...draft, [fieldId]: value };
  for (const field of fields) {
    if (field.type === "select" && field.optionsBy === fieldId) next[field.id] = "";
  }
  return next;
}

export function resolveFormSelects(
  fields: readonly NativePluginUiFormField[],
  draft: NativePluginUiFormDraft,
  scope: PluginUiBindingScope,
) {
  const selects = new Map<string, ReturnType<typeof resolveFormSelect>>();
  for (const field of fields) {
    if (field.type === "select") {
      selects.set(field.id, resolveFormSelect(field, draft, scope, selects.get(field.optionsBy ?? "")?.value));
    }
  }
  return selects;
}

export function resolveFormSelect(
  field: SelectField,
  draft: NativePluginUiFormDraft,
  scope: PluginUiBindingScope,
  sourceValue?: string,
): { options: PluginUiFormSelectOption[]; value: string } {
  const resolved = resolveBindable<unknown>(field.options, scope);
  const raw = field.optionsBy
    ? sourceValue && resolved && typeof resolved === "object" && !Array.isArray(resolved) && Object.hasOwn(resolved, sourceValue)
      ? (resolved as Record<string, unknown>)[sourceValue]
      : undefined
    : resolved;
  const options = new Map<string, PluginUiFormSelectOption>();
  if (Array.isArray(raw)) {
    for (const option of raw) {
      if (isPluginUiFormSelectOption(option) && !options.has(option.value)) {
        options.set(option.value, option);
      }
    }
  }
  // 未编辑的字段使用当前默认值，让先于状态挂载的表单也能读到迟到的数据。
  const candidate = Object.hasOwn(draft, field.id)
    ? draft[field.id]
    : resolveBindable<unknown>(field.defaultValue, scope);
  return {
    options: [...options.values()],
    value: typeof candidate === "string" && options.has(candidate) ? candidate : "",
  };
}

/**
 * 只发送声明字段，并按声明类型归一：
 * - `text` 原样发送（空串是有效值）；
 * - `number` 只发送有限数值，空值或无法解析时省略该键，不伪造 `0`；
 * - `boolean` 发送布尔；
 * - `select` 只发送仍存在于选项列表中的字符串值。
 * 草稿里多出来的键一律丢弃，插件不能借表单扩大载荷。
 */
export function normalizeFormValues(
  fields: readonly NativePluginUiFormField[],
  draft: NativePluginUiFormDraft,
  scope: PluginUiBindingScope = {},
): NativePluginUiFormValues {
  const values: NativePluginUiFormValues = {};
  const selects = resolveFormSelects(fields, draft, scope);
  for (const field of fields) {
    const value = draft[field.id];
    switch (field.type) {
      case "boolean":
        values[field.id] = value === true;
        break;
      case "number": {
        const raw = typeof value === "string" ? value.trim() : "";
        const parsed = raw === "" ? Number.NaN : Number(raw);
        if (Number.isFinite(parsed)) values[field.id] = parsed;
        break;
      }
      case "select": {
        const selected = selects.get(field.id)?.value;
        if (selected) values[field.id] = selected;
        break;
      }
      default:
        values[field.id] = typeof value === "string" ? value : "";
        break;
    }
  }
  return values;
}
