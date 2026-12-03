import { useId, useState } from "react";
import { Button } from "@/components/ui/button.js";
import { Checkbox } from "@/components/ui/checkbox.js";
import { Input } from "@/components/ui/input.js";
import { Label } from "@/components/ui/label.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import type { NativePluginUiNode } from "../contract.js";
import { resolveBindableString, type PluginUiBindingScope } from "../domain/binding.js";
import {
  normalizeFormValues,
  readInitialFormDraft,
  resolveFormSelects,
  setFormDraftValue,
} from "../domain/formValues.js";
import { isTrustedGesture } from "../domain/gesture.js";
import { blockedActionMessageId } from "./NativePluginUiButton.js";
import type { NativePluginUiRuntime } from "./nativePluginUiRuntime.js";

type FormNode = Extract<NativePluginUiNode, { type: "form" }>;

/**
 * 表单草稿只存在于当前客户端，提交时按声明字段归一后交给宿主的显式调用回调。
 * 在途期间禁用全部字段与提交，避免同一表单被提交两次。
 */
export function NativePluginUiForm({
  bindingScope = {},
  node,
  runtime,
}: {
  bindingScope?: PluginUiBindingScope;
  node: FormNode;
  runtime: NativePluginUiRuntime;
}) {
  const { intl, locale } = useZCodeIntl();
  const [draft, setDraft] = useState(() => readInitialFormDraft(node.fields));
  const idPrefix = useId();
  const availability = runtime.resolve(node.submitAction);
  const blockedMessageId = blockedActionMessageId(availability);
  const selects = resolveFormSelects(node.fields, draft, bindingScope);
  const canSubmit = availability.available && node.fields.every(
    (field) => field.type !== "select" || !field.required || Boolean(selects.get(field.id)?.value),
  );
  return (
    <form
      className="flex min-w-0 flex-col gap-2"
      data-testid="native-plugin-ui-form"
      onSubmit={(event) => event.preventDefault()}
    >
      {node.fields.map((field) => {
        const select = field.type === "select" ? selects.get(field.id) : undefined;
        const fieldId = `${idPrefix}-${field.id}`;
        const fieldTitle = resolveBindableString(field.title, {}, locale);
        const fieldPlaceholder = field.placeholder
          ? resolveBindableString(field.placeholder, {}, locale)
          : undefined;
        if (field.type === "boolean") {
          return (
            <div className="flex min-w-0 items-center gap-2" key={field.id}>
              <Checkbox
                checked={draft[field.id] === true}
                disabled={!availability.available}
                id={fieldId}
                onCheckedChange={(checked) => {
                  setDraft((current) => setFormDraftValue(current, field.id, checked === true));
                }}
              />
              <Label className="text-ui-base font-medium text-foreground-subtle" htmlFor={fieldId}>
                {fieldTitle}
              </Label>
            </div>
          );
        }
        const raw = draft[field.id];
        return (
          <div className="flex min-w-0 flex-col gap-1" key={field.id}>
            <Label className="text-ui-base font-medium text-foreground-subtle" htmlFor={fieldId}>
              {fieldTitle}
            </Label>
            {select && field.type === "select" ? (
              <Select
                disabled={!availability.available || select.options.length === 0}
                onValueChange={(value) => {
                  // 异步选项尚未同步到 Select 的原生控件时，可能产生空值变更。
                  if (value === "") return;
                  setDraft((current) => setFormDraftValue(current, field.id, value, node.fields));
                }}
                required={field.required}
                value={select.value}
              >
                <SelectTrigger className="w-full min-w-0" id={fieldId} size="lg">
                  <SelectValue placeholder={fieldPlaceholder} />
                </SelectTrigger>
                <SelectContent align="start" position="popper">
                  {select.options.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <Input
                disabled={!availability.available}
                id={fieldId}
                // 数字字段不用原生 number 控件：避免本地化解析与步进器差异，仍保留数字键盘。
                inputMode={field.type === "number" ? "decimal" : undefined}
                onChange={(event) => {
                  const value = event.currentTarget.value;
                  setDraft((current) => setFormDraftValue(current, field.id, value));
                }}
                placeholder={fieldPlaceholder}
                size="lg"
                type="text"
                value={typeof raw === "string" ? raw : ""}
              />
            )}
          </div>
        );
      })}
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Button
          disabled={!canSubmit}
          onClick={(event) => {
            event.preventDefault();
            // 脚本触发的表单提交也可能收到浏览器生成的可信 submit。用按钮的原生点击证明手势。
            if (!canSubmit || !isTrustedGesture(event)) return;
            runtime.invoke(node.submitAction, {
              input: normalizeFormValues(node.fields, draft, bindingScope),
              trusted: true,
            });
          }}
          size="lg"
          type="submit"
        >
          {node.submitTitle
            ? resolveBindableString(node.submitTitle, {}, locale)
            : intl.formatMessage({ id: "pluginUi.native.submit" })}
        </Button>
        {node.cancelTitle && runtime.onCancel ? (
          <Button
            onClick={(event) => {
              event.stopPropagation();
              if (isTrustedGesture(event)) runtime.onCancel?.();
            }}
            size="lg"
            type="button"
            variant="outline"
          >
            {resolveBindableString(node.cancelTitle, bindingScope, locale)}
          </Button>
        ) : null}
        {blockedMessageId ? (
          <span
            className="text-ui-xs text-foreground-subtlest"
            data-testid="native-plugin-ui-form-blocked"
          >
            {intl.formatMessage({ id: blockedMessageId })}
          </span>
        ) : null}
      </div>
    </form>
  );
}
