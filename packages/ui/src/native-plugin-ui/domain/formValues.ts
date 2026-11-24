import type { NativePluginUiFormField, NativePluginUiFormValues } from "../contract.js";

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
    draft[field.id] = field.type === "boolean" ? false : "";
  }
  return draft;
}

export function setFormDraftValue(
  draft: NativePluginUiFormDraft,
  fieldId: string,
  value: string | boolean,
): NativePluginUiFormDraft {
  return { ...draft, [fieldId]: value };
}

/**
 * 只发送声明字段，并按声明类型归一：
 * - `text` 原样发送（空串是有效值）；
 * - `number` 只发送有限数值，空值或无法解析时省略该键，不伪造 `0`；
 * - `boolean` 发送布尔。
 * 草稿里多出来的键一律丢弃，插件不能借表单扩大载荷。
 */
export function normalizeFormValues(
  fields: readonly NativePluginUiFormField[],
  draft: NativePluginUiFormDraft,
): NativePluginUiFormValues {
  const values: NativePluginUiFormValues = {};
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
      default:
        values[field.id] = typeof value === "string" ? value : "";
        break;
    }
  }
  return values;
}
