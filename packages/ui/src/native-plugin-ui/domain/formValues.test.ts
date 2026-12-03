import { describe, expect, it } from "vitest";
import type { NativePluginUiFormField } from "../contract.js";
import { normalizeFormValues, readInitialFormDraft, setFormDraftValue } from "./formValues.js";

const fields: NativePluginUiFormField[] = [
  { id: "name", title: "Name" },
  { id: "count", title: "Count", type: "number" },
  { id: "enabled", title: "Enabled", type: "boolean" },
];

describe("native plugin ui form values", () => {
  it("初始草稿按字段类型初始化", () => {
    expect(readInitialFormDraft(fields)).toEqual({ count: "", enabled: false, name: "" });
  });

  it("提交载荷只包含声明字段并忽略草稿多余键", () => {
    const draft = { count: "7", enabled: true, name: "sample", unexpected: "x" };
    expect(normalizeFormValues(fields, draft)).toEqual({ count: 7, enabled: true, name: "sample" });
  });

  it("空或不可解析的数字字段被省略，不伪造 0", () => {
    expect(normalizeFormValues(fields, { count: "  ", enabled: false, name: "a" })).toEqual({
      enabled: false,
      name: "a",
    });
    expect(normalizeFormValues(fields, { count: "abc", enabled: false, name: "a" })).toEqual({
      enabled: false,
      name: "a",
    });
  });

  it("布尔字段只认布尔真值，文本字段保留原样", () => {
    expect(normalizeFormValues(fields, { count: "1.5", enabled: "true", name: " a " })).toEqual({
      count: 1.5,
      enabled: false,
      name: " a ",
    });
  });

  it("resolves late defaults and submits only current options without replacing user edits", () => {
    const selectFields: NativePluginUiFormField[] = [{
      id: "model",
      title: "Model",
      type: "select",
      options: { $bind: "$item.models" },
      defaultValue: { $bind: "defaultModel", fallback: "a" },
    }];
    const draft = readInitialFormDraft(selectFields);
    expect(normalizeFormValues(selectFields, draft)).toEqual({});

    const state = { defaultModel: "b" };
    const a = { value: "a", label: "Model A" };
    const b = { value: "b", label: "Model B" };
    const scope = { state, item: { models: [a, b] } };
    expect(normalizeFormValues(selectFields, draft, scope)).toEqual({ model: "b" });
    const edited = setFormDraftValue(draft, "model", "a");
    expect(normalizeFormValues(selectFields, edited, scope)).toEqual({ model: "a" });
    expect(normalizeFormValues(selectFields, edited, { state, item: { models: [b] } })).toEqual({});
    expect(normalizeFormValues(selectFields, draft, { item: { models: [a] } })).toEqual({ model: "a" });
    expect(normalizeFormValues(selectFields, draft, { state, item: { models: [{ value: "b", label: 1 }] } })).toEqual({});
  });

  it("resolves dependent selects and clears the edited choice when its source changes", () => {
    const linked: NativePluginUiFormField[] = [
      { id: "model", title: "Model", type: "select", options: [{ value: "a", label: "A" }, { value: "b", label: "B" }], defaultValue: "a" },
      { id: "thought", title: "Thought", type: "select", optionsBy: "model", options: { $bind: "levels" }, defaultValue: "high" },
    ];
    const scope = { state: { levels: {
      a: [{ value: "low", label: "Low" }, { value: "high", label: "High" }],
      b: [{ value: "low", label: "Low" }],
    } } };
    expect(normalizeFormValues(linked, {}, scope)).toEqual({ model: "a", thought: "high" });
    const edited = { model: "a", thought: "low" };
    const switched = setFormDraftValue(edited, "model", "b", linked);
    expect(normalizeFormValues(linked, switched, scope)).toEqual({ model: "b" });
    expect(normalizeFormValues(linked, { model: "b", thought: "high" }, scope)).toEqual({ model: "b" });
  });

  it("setFormDraftValue 不修改原草稿", () => {
    const draft = readInitialFormDraft(fields);
    const next = setFormDraftValue(draft, "name", "next");
    expect(draft.name).toBe("");
    expect(next.name).toBe("next");
  });
});
