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

  it("setFormDraftValue 不修改原草稿", () => {
    const draft = readInitialFormDraft(fields);
    const next = setFormDraftValue(draft, "name", "next");
    expect(draft.name).toBe("");
    expect(next.name).toBe("next");
  });
});
